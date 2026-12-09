// Cloudflare Worker for guidebook.hard2beat.vc/api/*  (the page itself stays on GitHub Pages).
// POST /api/lead: validate -> honeypot -> origin -> rate limit -> Turnstile -> Airtable (webhook) + Brevo email.
// The guidebook link is only ever sent by email. Secrets live in Worker secrets, see SETUP.md.
//
// Launch mode: before LAUNCH_AT (ISO time, default 2026-12-16T09:00:00Z = 10:00 CET) signups are stored
// in Airtable and queued in KV (PENDING), and no email is sent. A cron trigger (every 5 min) sends the queued
// emails once LAUNCH_AT has passed, deleting each queue entry after Brevo accepts it. After launch,
// signups get the email immediately, as before.
import { SUBJECT, HTML } from './email-template.js';

const DEFAULT_LAUNCH = '2026-12-16T09:00:00Z';
const PLACEHOLDER_URL = 'https://guidebook.hard2beat.vc/';
const launchAt = (env) => Date.parse(env.LAUNCH_AT || DEFAULT_LAUNCH);
const isLive = (env, now = Date.now()) => now >= launchAt(env);

const MAX = { name: 120, email: 254, company: 160 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
const clean = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/lead') return json({ error: 'not_found' }, 404);
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    return handleLead(request, env);
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(sendQueued(env));
  },
};

// Sends queued pre-launch emails once the guidebook is live. Safe to run repeatedly.
export async function sendQueued(env) {
  if (!isLive(env) || !env.PENDING) return { skipped: 'not live' };
  if (!env.GUIDEBOOK_URL || env.GUIDEBOOK_URL === PLACEHOLDER_URL) {
    console.error('GUIDEBOOK_URL is still the placeholder: not sending queued emails');
    return { skipped: 'no guidebook url' };
  }
  let sent = 0, failed = 0, cursor;
  const started = Date.now();
  do {
    const page = await env.PENDING.list({ cursor, limit: 100 });
    for (const k of page.keys) {
      if (Date.now() - started > 25000) return { sent, failed, more: true }; // next cron run continues
      const lead = await env.PENDING.get(k.name, 'json');
      if (!lead) continue;
      if ((lead.attempts || 0) >= 3 && Date.now() - (lead.lastAttempt || 0) < 3600000) continue;
      try {
        await sendEmail(env, lead);
        await env.PENDING.delete(k.name);
        sent++;
      } catch (e) {
        failed++;
        const attempts = (lead.attempts || 0) + 1;
        console.error('queued send failed', k.name, attempts, e);
        // Keep the entry (e.g. Brevo daily quota hit); after 3 tries, retry at most hourly.
        await env.PENDING.put(k.name, JSON.stringify({ ...lead, attempts, lastAttempt: Date.now() }));
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  console.log('queued emails', { sent, failed });
  return { sent, failed };
}

export async function handleLead(request, env) {
  if (!(request.headers.get('Content-Type') || '').includes('application/json')) {
    return json({ error: 'unsupported_media_type' }, 415);
  }
  const origin = request.headers.get('Origin');
  if (env.ALLOWED_ORIGINS) {
    const allowed = env.ALLOWED_ORIGINS.split(',').map((s) => s.trim());
    if (!origin || !allowed.includes(origin)) return json({ error: 'forbidden' }, 403);
  }

  let data;
  try {
    data = await request.json();
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  if (data.website) return json({ ok: true }); // honeypot: pretend success

  const lead = {
    name: clean(data.name, MAX.name),
    email: clean(data.email, MAX.email).toLowerCase(),
    company: clean(data.company, MAX.company),
    newsletter: data.newsletter === true,
    source: clean(data.source, 80) || 'deep-tech-investor-guidebook-2026',
  };
  const errors = [];
  if (!lead.name) errors.push('name');
  if (!EMAIL_RE.test(lead.email)) errors.push('email');
  if (!lead.company) errors.push('company');
  if (errors.length) return json({ error: 'validation', fields: errors }, 422);

  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (env.RATE_LIMITER) {
    try {
      const { success } = await env.RATE_LIMITER.limit({ key: ip || 'unknown' });
      if (!success) return json({ error: 'rate_limited' }, 429);
    } catch (e) {
      console.error('rate limiter error', e);
    }
  }

  if (env.TURNSTILE_SECRET_KEY) {
    const form = new FormData();
    form.append('secret', env.TURNSTILE_SECRET_KEY);
    form.append('response', typeof data.turnstileToken === 'string' ? data.turnstileToken : '');
    if (ip) form.append('remoteip', ip);
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    const v = await r.json().catch(() => ({}));
    if (!v.success) return json({ error: 'captcha_failed' }, 403);
  }

  const now = new Date().toISOString();

  // Before launch: store the lead and queue the email for the launch-time cron.
  if (!isLive(env)) {
    if (!env.PENDING) return json({ error: 'not_configured' }, 500);
    const [airtable, queued, newsletter] = await Promise.allSettled([
      saveToAirtable(env, lead, now),
      env.PENDING.put(lead.email, JSON.stringify(lead)),
      lead.newsletter ? addToNewsletter(env, lead) : Promise.resolve('skipped'),
    ]);
    if (airtable.status === 'rejected') console.error('airtable failed', airtable.reason);
    if (newsletter.status === 'rejected') console.error('brevo newsletter failed', newsletter.reason);
    if (queued.status === 'rejected') {
      console.error('queue failed', queued.reason);
      return json({ error: 'queue_failed' }, 502);
    }
    return json({ ok: true, mode: 'scheduled', launchAt: new Date(launchAt(env)).toISOString() });
  }

  if (!env.GUIDEBOOK_URL) {
    console.error('GUIDEBOOK_URL is not set');
    return json({ error: 'not_configured' }, 500);
  }

  const [airtable, email, newsletter] = await Promise.allSettled([
    saveToAirtable(env, lead, now),
    sendEmail(env, lead),
    lead.newsletter ? addToNewsletter(env, lead) : Promise.resolve('skipped'),
  ]);
  if (airtable.status === 'rejected') console.error('airtable failed', airtable.reason);
  if (email.status === 'rejected') console.error('brevo email failed', email.reason);
  if (newsletter.status === 'rejected') console.error('brevo newsletter failed', newsletter.reason);

  // The email is the only way the visitor gets the link, so a failed send is a failed request.
  if (email.status === 'rejected') return json({ error: 'email_failed' }, 502);
  return json({ ok: true, mode: 'sent' });
}

// Airtable: an automation with a "When webhook received" trigger creates the row.
// The webhook can only add a row to the Guidebook leads table; no Airtable token is needed.
async function saveToAirtable(env, lead, now) {
  if (!env.AIRTABLE_WEBHOOK_URL) throw new Error('airtable not configured');
  const res = await fetch(env.AIRTABLE_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...lead, consentAt: now }),
  });
  if (!res.ok) throw new Error(`airtable ${res.status}: ${await res.text()}`);
}

async function sendEmail(env, lead) {
  if (!env.BREVO_API_KEY || !env.SENDER_EMAIL) throw new Error('brevo not configured');
  const firstName = lead.name.split(' ')[0];
  const html = HTML.replaceAll('{{FIRST_NAME}}', esc(firstName)).replaceAll('{{LINK}}', esc(env.GUIDEBOOK_URL));
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: env.SENDER_EMAIL, name: env.SENDER_NAME || 'Hard2beat' },
      ...(env.REPLY_TO ? { replyTo: { email: env.REPLY_TO } } : {}),
      to: [{ email: lead.email, name: lead.name }],
      subject: SUBJECT,
      htmlContent: html,
      textContent:
        `Hi ${firstName},\n\nHere's your copy of the essential guide to Poland's emerging deep-tech ecosystem: its companies, capital and the sectors with the strongest investment potential.\n\nOpen the guidebook: ${env.GUIDEBOOK_URL}\n\nInvesting in Polish deep tech? Reply to this email. We're happy to talk, and we'll keep you posted on co-investment opportunities.\n\nThe Hard2beat team\n\nYou're receiving this email because you requested the guidebook at guidebook.hard2beat.vc.`,
      tags: ['guidebook-2026'],
    }),
  });
  if (!res.ok) throw new Error(`brevo ${res.status}: ${await res.text()}`);
}

async function addToNewsletter(env, lead) {
  if (!env.BREVO_API_KEY || !env.BREVO_NEWSLETTER_LIST_ID) return 'skipped';
  const res = await fetch('https://api.brevo.com/v3/contacts', {
    method: 'POST',
    headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      email: lead.email,
      attributes: { FIRSTNAME: lead.name.split(' ')[0] },
      listIds: [Number(env.BREVO_NEWSLETTER_LIST_ID)],
      updateEnabled: true,
    }),
  });
  if (!res.ok && res.status !== 204) throw new Error(`brevo contacts ${res.status}: ${await res.text()}`);
}

// Cloudflare Worker for guidebook.hard2beat.vc/api/*  (the page itself stays on GitHub Pages).
// POST /api/lead: validate -> honeypot -> origin -> rate limit -> Turnstile -> Airtable (webhook) + Brevo email.
// The guidebook link is only ever sent by email. Secrets live in Worker secrets, see SETUP.md.
//
// Launch mode: before LAUNCH_AT (ISO time, default 2026-12-16T09:00:00Z = 10:00 CET) signups are stored
// in Airtable and queued in KV (PENDING), and no email is sent. A cron trigger (every 5 min) sends the queued
// emails once LAUNCH_AT has passed, deleting each queue entry after Brevo accepts it. The queue can also be
// sent by hand: POST /api/admin/send-queued (see SETUP.md). After launch, signups get the email immediately.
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
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Report page used in emails: guidebook.hard2beat.vc/2026_Polands_Deep_Tech_Guidebook/viewreport
    // shows the published deck embedded on our domain.
    const reportPath = url.pathname.replace(/\/$/, '');
    if (reportPath === REPORT_PATH) return reportPage(env);
    if (reportPath === '/2026_Polands_Deep_Tech_Guidebook_viewreport' || reportPath === '/2026_Polands_Deep_Tech_Guidebook') {
      return Response.redirect(`https://guidebook.hard2beat.vc${REPORT_PATH}`, 301);
    }
    if (url.pathname === '/api/admin/send-queued') return handleAdminSend(request, env, url);
    if (url.pathname !== '/api/lead') return json({ error: 'not_found' }, 404);
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    return handleLead(request, env, ctx);
  },
  async scheduled(event, env, ctx) {
    if (env.AUTO_SEND === 'false') return; // manual sending only
    ctx.waitUntil(sendQueued(env));
  },
};

const REPORT_PATH = '/2026_Polands_Deep_Tech_Guidebook/viewreport';

function reportPage(env) {
  if (!env.REPORT_EMBED_URL) return json({ error: 'not_found' }, 404);
  const title = "Poland's Deep Tech: An Investor's Guidebook 2026 | Hard2beat";
  // Same deck opened directly in Google Slides (the /pub view instead of /pubembed).
  const pubUrl = env.REPORT_EMBED_URL.replace('/pubembed', '/pub');
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">
<title>${title}</title><link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<style>
html,body{margin:0;height:100%;background:#0c0c14;color:#eeedf2;font-family:Inter,'Helvetica Neue',Arial,sans-serif}
.bar{height:52px;display:flex;align-items:center;justify-content:space-between;padding:0 20px;border-bottom:1px solid #252540;box-sizing:border-box}
.bar a{color:#eeedf2;text-decoration:none}.logo{font-weight:900;letter-spacing:-.3px}
.bar .sub{font-size:13px;color:#9b99a8}
.right{display:flex;align-items:center;gap:20px;min-width:0}
.bar .cta{display:inline-flex;align-items:center;gap:8px;padding:8px 14px;border:1px solid #333358;background:none;color:#eeedf2;font:inherit;font-size:11px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;white-space:nowrap;cursor:pointer;transition:border-color .2s,color .2s}
.bar .cta:hover{border-color:#9b30b0;color:#c87ad8}
.bar .cta[hidden]{display:none}
.right{gap:12px}.right .sub{margin-right:8px}
/* The embed adds a ~35px toolbar under the slide: size the frame so the slide itself fills the width. */
.wrap{--tb:35px;--w:min(100vw - 32px,(100vh - 118px - var(--tb)) * 16 / 9);height:calc(100vh - 52px);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:16px;box-sizing:border-box}
@supports (height:100dvh){.wrap{--w:min(100vw - 32px,(100dvh - 118px - var(--tb)) * 16 / 9);height:calc(100dvh - 52px)}}
.frame{width:var(--w);height:calc(var(--w) * 9 / 16 + var(--tb));background:#000}
.frame:fullscreen{width:100vw;height:100vh;display:flex;align-items:center;justify-content:center}
.frame:fullscreen iframe{width:min(100vw,(100vh - 35px) * 16 / 9);height:calc(min(100vw,(100vh - 35px) * 16 / 9) * 9 / 16 + 35px)}
iframe{width:100%;height:100%;border:0;display:block}
.hint{display:none;margin:0;font-size:13px;color:#9b99a8;text-align:center}
.gsp{margin:0;font-size:12px;color:#8a8898;text-align:center}
.gs{font-size:12px;color:#8a8898;text-decoration:none;border-bottom:1px solid #333358;padding-bottom:1px}
.gs:hover{color:#eeedf2;border-color:#9b30b0}
@media (max-width:760px){.bar .sub{display:none}}
@media (max-width:600px){.fs-l{display:none}.bar .cta{padding:8px 11px}.bar{padding:0 16px}}
@media (max-width:600px) and (orientation:portrait){.hint{display:block}}
/* Phone in landscape: hide our bar and padding so the deck uses the whole screen height. */
@media (max-height:500px) and (orientation:landscape){.bar,.gsp{display:none}.wrap{--w:min(100vw,(100vh - var(--tb)) * 16 / 9);height:100vh;padding:0;gap:0}
@supports (height:100dvh){.wrap{--w:min(100vw,(100dvh - var(--tb)) * 16 / 9);height:100dvh}}}
</style></head><body>
<div class="bar"><a class="logo" href="https://guidebook.hard2beat.vc/">HARD2BEAT</a><div class="right"><span class="sub">Poland's Deep Tech: An Investor's Guidebook 2026</span><button class="cta" id="fs" type="button" aria-label="Full screen" hidden><svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M1 5V1h4M9 1h4v4M13 9v4H9M5 13H1V9"/></svg><span class="fs-l">Full screen</span></button><a class="cta" href="https://themoat.hard2beat.vc/">Join THE MOAT 2027 &rarr;</a></div></div>
<div class="wrap"><div class="frame"><iframe id="deck" src="${esc(env.REPORT_EMBED_URL)}" allowfullscreen="true" mozallowfullscreen="true" webkitallowfullscreen="true" title="${esc(title)}"></iframe></div><p class="hint">Tip: turn your phone sideways for a bigger view.</p><p class="gsp">Problems viewing? <a class="gs" href="${esc(pubUrl)}" target="_blank" rel="noopener">View it directly in Google Slides</a></p></div>
<script>
// Keep keyboard focus inside the deck, so arrow keys flip slides without clicking it first.
(function(){var f=document.getElementById('deck');
function go(){try{f.focus();if(f.contentWindow)f.contentWindow.focus();}catch(e){}}
f.addEventListener('load',function(){go();setTimeout(go,400);setTimeout(go,1500);});
window.addEventListener('focus',function(){setTimeout(go,0);});
document.addEventListener('keydown',go,true);
document.addEventListener('click',function(e){if(e.target!==f&&!(e.target.closest&&e.target.closest('#fs')))go();});
// Our own full-screen button, shown only where the browser supports it (not on iPhone Safari).
var b=document.getElementById('fs'),el=f.parentNode;
var req=el.requestFullscreen||el.webkitRequestFullscreen;
if(req&&(document.fullscreenEnabled||document.webkitFullscreenEnabled)){b.hidden=false;
b.addEventListener('click',function(){var r=req.call(el);if(r&&r.then)r.then(go,function(){});else go();});}
go();})();
</script>
</body></html>`;
  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'X-Robots-Tag': 'noindex' },
  });
}

// Sends queued pre-launch emails. Used by the cron (only after LAUNCH_AT, unless AUTO_SEND is "false")
// and by the manual admin endpoint. Safe to run repeatedly and from both at once: an entry is locked
// for 10 minutes while it is being sent and deleted once Brevo accepts it, so nobody gets two emails.
// One run sends at most BATCH emails (Workers subrequest limit: each email = Brevo + Airtable call); the next run continues.
const BATCH = 20;
const LOCK_MS = 10 * 60 * 1000;
const hasRealUrl = (env) => !!env.GUIDEBOOK_URL && env.GUIDEBOOK_URL !== PLACEHOLDER_URL;

export async function sendQueued(env, { force = false, dryRun = false } = {}) {
  if (!env.PENDING) return { skipped: 'no queue' };
  if (!force && !dryRun && !isLive(env)) return { skipped: 'not live yet', launchAt: new Date(launchAt(env)).toISOString() };
  if (!dryRun && !hasRealUrl(env)) {
    console.error('GUIDEBOOK_URL is still the placeholder: not sending queued emails');
    return { skipped: 'GUIDEBOOK_URL is still the placeholder' };
  }
  let sent = 0, failed = 0, waiting = 0, locked = 0, queued = 0, more = false, cursor;
  do {
    const page = await env.PENDING.list({ cursor, limit: 1000 });
    for (const k of page.keys) {
      queued++;
      if (dryRun) continue;
      if (sent + failed >= BATCH) { more = true; continue; }
      const lead = await env.PENDING.get(k.name, 'json');
      if (!lead) continue;
      const now = Date.now();
      if ((lead.lockedUntil || 0) > now) { locked++; continue; }
      if ((lead.attempts || 0) >= 3 && now - (lead.lastAttempt || 0) < 3600000) { waiting++; continue; }
      await env.PENDING.put(k.name, JSON.stringify({ ...lead, lockedUntil: now + LOCK_MS }));
      try {
        await sendEmail(env, lead);
        await env.PENDING.delete(k.name);
        sent++;
        await markReportSent(env, lead).catch((e) => console.error('airtable report-sent failed', k.name, e));
      } catch (e) {
        failed++;
        const attempts = (lead.attempts || 0) + 1;
        console.error('queued send failed', k.name, attempts, e);
        // Keep the entry (e.g. Brevo daily quota hit); after 3 tries, retry at most hourly.
        await env.PENDING.put(k.name, JSON.stringify({ ...lead, attempts, lastAttempt: Date.now(), lockedUntil: 0 }));
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  const result = dryRun
    ? { dryRun: true, queued, guidebookUrlSet: hasRealUrl(env) }
    : { sent, failed, remaining: queued - sent, lockedByOtherRun: locked, waitingForRetry: waiting, more };
  console.log('queued emails', result);
  return result;
}

// Manual trigger: POST /api/admin/send-queued with "Authorization: Bearer <ADMIN_TOKEN>".
// ?dry=1 only counts the queue. Before LAUNCH_AT it refuses unless ?force=1.
// Tests: ?test=<email>[&link=https://...] sends a preview only; ?only=<email>[&link=...] sends one queued person.
async function handleAdminSend(request, env, url) {
  if (!env.ADMIN_TOKEN) return json({ error: 'not_found' }, 404);
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!(await safeEqual(given, env.ADMIN_TOKEN))) return json({ error: 'unauthorized' }, 401);
  const q = url.searchParams;
  // Optional link override for tests (the real GUIDEBOOK_URL may still be the placeholder).
  const link = q.get('link') || '';
  if (link && !/^https:\/\//.test(link)) return json({ error: 'link must start with https://' }, 400);
  const testEnv = link ? { ...env, GUIDEBOOK_URL: link } : env;

  // ?test=<email>: send the launch email to that address only. No queue, no Airtable, nothing marked as sent.
  if (q.get('test')) {
    const email = clean(q.get('test'), MAX.email).toLowerCase();
    if (!EMAIL_RE.test(email)) return json({ error: 'invalid test email' }, 400);
    try {
      await sendEmail({ ...testEnv, GUIDEBOOK_URL: testEnv.GUIDEBOOK_URL || PLACEHOLDER_URL }, { name: clean(q.get('name') || 'Test', MAX.name), email });
      return json({ ok: true, test: email, link: testEnv.GUIDEBOOK_URL });
    } catch (e) {
      return json({ error: 'email_failed', detail: String(e).slice(0, 300) }, 502);
    }
  }

  // ?only=<email>: run the real queued send for that one person (removes them from the queue, stamps Airtable).
  if (q.get('only')) {
    const email = clean(q.get('only'), MAX.email).toLowerCase();
    const lead = env.PENDING && (await env.PENDING.get(email, 'json'));
    if (!lead) return json({ error: 'not in queue', email }, 404);
    if (!hasRealUrl(testEnv)) return json({ skipped: 'GUIDEBOOK_URL is still the placeholder (add &link=https://...)' });
    try {
      await sendEmail(testEnv, lead);
      await env.PENDING.delete(email);
      await markReportSent(env, lead).catch((e) => console.error('airtable report-sent failed', email, e));
      return json({ ok: true, sent: email, link: testEnv.GUIDEBOOK_URL });
    } catch (e) {
      return json({ error: 'email_failed', detail: String(e).slice(0, 300) }, 502);
    }
  }

  const dryRun = q.get('dry') === '1';
  const force = q.get('force') === '1';
  return json(await sendQueued(env, { force, dryRun }));
}

async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([a, b].map((x) => crypto.subtle.digest('SHA-256', enc.encode(x))));
  const va = new Uint8Array(ha), vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

export async function handleLead(request, env, ctx) {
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
  // Stamp "Deeptech Report Sent At" a little later, so the row created above exists by then.
  const stamp = async () => {
    await new Promise((r) => setTimeout(r, 20000));
    await markReportSent(env, lead).catch((e) => console.error('airtable report-sent failed', e));
  };
  if (ctx) ctx.waitUntil(stamp());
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

// Airtable automation "Guidebook: report sent": sets only "Deeptech Report Sent At" on the lead's
// Web Leads row(s) with Source = deep-tech-investor-guidebook-2026. Optional: skipped if not configured.
async function markReportSent(env, lead) {
  if (!env.AIRTABLE_REPORT_SENT_WEBHOOK_URL) return 'skipped';
  const res = await fetch(env.AIRTABLE_REPORT_SENT_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: lead.email,
      source: lead.source || 'deep-tech-investor-guidebook-2026',
      sentAt: new Date().toISOString(),
    }),
  });
  if (!res.ok) throw new Error(`airtable report-sent ${res.status}: ${await res.text()}`);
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

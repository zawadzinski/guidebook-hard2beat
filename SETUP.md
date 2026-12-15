# Guidebook form: how it works and how to maintain it

Status 09.12.2026: page on GitHub Pages, form backend live as a Cloudflare Worker, pre-launch mode until 16.12.2026 10:00 CET.

## Architecture
- **Page:** `index.html` + `assets/`, served by GitHub Pages at guidebook.hard2beat.vc (DNS proxied by Cloudflare).
- **Backend:** Cloudflare Worker `guidebook-api` (`worker/src/index.js`), routed on `guidebook.hard2beat.vc/api/*`.
  `POST /api/lead` validates the fields, checks the honeypot, the Origin, a rate limit (5/min per IP) and
  the Turnstile captcha, then:
  1. posts the lead to an Airtable automation webhook ("Guidebook leads: website signup" in Hard2beat Intranet),
     which adds a row to the **Web Leads** table (Source = deep-tech-investor-guidebook-2026). No Airtable token exists anywhere.
  2. sends the email with the guidebook link via the Brevo API (HTML built from `email/guidebook-email.html`).
  3. adds newsletter opt-ins to a Brevo list, if `BREVO_NEWSLETTER_LIST_ID` is set.
  The page only says "check your inbox". The link is never shown on the page.
  4. after the email is sent, posts to a second Airtable automation ("Guidebook: report sent"), which sets
     **Deeptech Report Sent At** on that lead's Guidebook row(s). It touches no other column (Notified at / Send 2027 notice
     belong to THE MOAT).

## Launch mode (publication Wed 16.12.2026, 10:00 CET = 09:00 UTC)
- The switch is keyed off one date: `CONFIG.LAUNCH_AT` in `index.html` and `LAUNCH_AT` in the Worker. No redeploy needed at launch.
- **Before launch** the page shows a countdown and "we'll email you the link at 10:00 CET". The Worker stores the lead in
  Airtable and queues it in the KV namespace `guidebook-pending` (binding `PENDING`); no email is sent.
  The done panel says "You're on the list".
- **At launch** a Cron Trigger (every 5 min) emails everyone in the queue and removes them. Failed sends are retried
  (after 3 failures, once an hour). The cron sends nothing while `GUIDEBOOK_URL` is still the placeholder.
- **After launch** the countdown disappears (no reload needed) and signups get the email immediately, as before.
- Brevo free plan = 300 emails/day. A bigger queue continues the next day; upgrade Brevo before launch if needed.
- To move the date, change both `LAUNCH_AT` values (Worker variable + `index.html`).

### Sending the queue by hand
Needs the Worker secret `ADMIN_TOKEN` (set it in Cloudflare > guidebook-api > Settings > Variables and Secrets;
without it the endpoint does not exist). Keep the token in your password manager.
```
export TOKEN='<ADMIN_TOKEN>'
# 1. Dry run: how many people are waiting (sends nothing)
curl -s -X POST -H "Authorization: Bearer $TOKEN" "https://guidebook.hard2beat.vc/api/admin/send-queued?dry=1"
# 2. Send (after 10:00 CET on 16.12)
curl -s -X POST -H "Authorization: Bearer $TOKEN" "https://guidebook.hard2beat.vc/api/admin/send-queued"
# 2b. Send before LAUNCH_AT (deliberate early send)
curl -s -X POST -H "Authorization: Bearer $TOKEN" "https://guidebook.hard2beat.vc/api/admin/send-queued?force=1"
```
- **Test without touching anyone:** `...send-queued?test=you@hard2beat.vc` emails the launch email to that address only
  (add `&link=https://...` to try a specific link). Nothing is queued, sent or stamped in Airtable.
- **Test the real path for one person:** `...send-queued?only=you@hard2beat.vc&link=https://...` sends that person's
  queued email, removes them from the queue and stamps "Deeptech Report Sent At". Sign up with your own address first.
- One call sends up to 20 emails. Repeat while the answer says `"more": true`.
- It refuses to send while `GUIDEBOOK_URL` is the placeholder.
- Nobody gets two emails: each person is removed from the queue once sent, and locked while being sent,
  so the manual run and the cron can overlap safely.
- To switch the automatic 10:00 send off and only send by hand, add the variable `AUTO_SEND` = `false`.

## Configuration (Cloudflare > Workers & Pages > guidebook-api > Settings > Variables and Secrets)
| Name | Type | Value |
|---|---|---|
| `GUIDEBOOK_URL` | variable | link to the guidebook (TODO: real link, needed before launch) |
| `LAUNCH_AT` | variable | 2026-12-16T09:00:00Z |
| `AUTO_SEND` | variable, optional | `false` turns off the automatic send at launch |
| `ADMIN_TOKEN` | secret, optional | enables the manual send endpoint |
| `SENDER_EMAIL` / `SENDER_NAME` | variable | we@hard2beat.vc / Hard2beat (domain authenticated in Brevo) |
| `REPLY_TO` | variable, optional | where replies go, if not the sender |
| `ALLOWED_ORIGINS` | variable | https://guidebook.hard2beat.vc |
| `BREVO_NEWSLETTER_LIST_ID` | variable, optional | Brevo list ID for newsletter opt-ins |
| `BREVO_API_KEY` | secret | Brevo > SMTP & API > API keys |
| `TURNSTILE_SECRET_KEY` | secret | Turnstile widget "guidebook.hard2beat.vc form" |
| `AIRTABLE_WEBHOOK_URL` | secret | webhook URL of the Airtable automation |
| `AIRTABLE_REPORT_SENT_WEBHOOK_URL` | secret | webhook of the Airtable automation "Guidebook: report sent" |
| `PENDING` | KV binding | namespace `guidebook-pending` (pre-launch queue) |

The Turnstile **site key** is public and set in `CONFIG.TURNSTILE_SITE_KEY` in `index.html`.

## Changing the email
Edit `email/guidebook-email.html`, run `node scripts/build-email.mjs`, then `npx wrangler deploy`.

## Deploying the Worker
`npx wrangler deploy` from this folder (uses `wrangler.toml`). Secrets are kept between deploys.

## Notes
- Airtable automation must stay **on** in Airtable, or leads are not stored (emails still go out).

## Report page (15.12.2026)

`https://guidebook.hard2beat.vc/2026_Polands_Deep_Tech_Guidebook/viewreport` is served by the Worker
(`reportPage()` in worker/src/index.js; Cloudflare route `guidebook.hard2beat.vc/2026_Polands_Deep_Tech_Guidebook*`; the old `_viewreport` path 301-redirects; a small script keeps keyboard focus in the deck so arrow keys work without a click; top-right "Full screen" button (only where the Fullscreen API exists, so not on iPhone) and "Join THE MOAT 2027" button; our bar hidden in phone landscape; frame sized for the embed's ~35px toolbar; phone-portrait hint to rotate). It embeds the published Google Slides deck
from the `REPORT_EMBED_URL` var on our domain, with `noindex`. `GUIDEBOOK_URL` (the link in emails) points to this page,
so swapping the deck later only needs a new `REPORT_EMBED_URL`, not new emails.

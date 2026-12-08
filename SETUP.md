# Guidebook form: how it works and how to maintain it

Status 08.12.2026: page on GitHub Pages, form backend live as a Cloudflare Worker.

## Architecture
- **Page:** `index.html` + `assets/`, served by GitHub Pages at guidebook.hard2beat.vc (DNS proxied by Cloudflare).
- **Backend:** Cloudflare Worker `guidebook-api` (`worker/src/index.js`), routed on `guidebook.hard2beat.vc/api/*`.
  `POST /api/lead` validates the fields, checks the honeypot, the Origin, a rate limit (5/min per IP) and
  the Turnstile captcha, then:
  1. posts the lead to an Airtable automation webhook ("Guidebook leads: website signup" in Hard2beat Intranet),
     which adds a row to the **Guidebook leads** table. No Airtable token exists anywhere.
  2. sends the email with the guidebook link via the Brevo API (HTML built from `email/guidebook-email.html`).
  3. adds newsletter opt-ins to a Brevo list, if `BREVO_NEWSLETTER_LIST_ID` is set.
  The page only says "check your inbox". The link is never shown on the page.

## Configuration (Cloudflare > Workers & Pages > guidebook-api > Settings > Variables and Secrets)
| Name | Type | Value |
|---|---|---|
| `GUIDEBOOK_URL` | variable | link to the guidebook (TODO: real link) |
| `SENDER_EMAIL` / `SENDER_NAME` | variable | me@hard2beat.vc / Hard2beat (verified in Brevo) |
| `REPLY_TO` | variable, optional | where replies go, if not the sender |
| `ALLOWED_ORIGINS` | variable | https://guidebook.hard2beat.vc |
| `BREVO_NEWSLETTER_LIST_ID` | variable, optional | Brevo list ID for newsletter opt-ins |
| `BREVO_API_KEY` | secret | Brevo > SMTP & API > API keys |
| `TURNSTILE_SECRET_KEY` | secret | Turnstile widget "guidebook.hard2beat.vc form" |
| `AIRTABLE_WEBHOOK_URL` | secret | webhook URL of the Airtable automation |

The Turnstile **site key** is public and set in `CONFIG.TURNSTILE_SITE_KEY` in `index.html`.

## Changing the email
Edit `email/guidebook-email.html`, run `node scripts/build-email.mjs`, then `npx wrangler deploy`.

## Deploying the Worker
`npx wrangler deploy` from this folder (uses `wrangler.toml`). Secrets are kept between deploys.

## Notes
- `functions/` is the old Cloudflare Pages version and can be deleted.
- Airtable automation must stay **on** in Airtable, or leads are not stored (emails still go out).

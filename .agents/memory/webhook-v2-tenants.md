---
name: Webhook v2 tenant allowlist
description: Why ArchiDoc webhooks returned 401 for months, and how the v2 tenant setting must be kept.
---
The legacy allowlist secret ARCHISIGN_WEBHOOK_V2_TENANTS, when set, is the only source for v2 dual-emit. It listed only architrak, so ArchiDoc (which requires v2) rejected every delivery with 401 from August to 2026-12-12. On 2026-12-12 the user set it to `architrak,archidoc`.

**Why:** a 401 is non-retryable, so each rejected delivery went straight to dead-letter, one alert per event.

**How to apply:**
- Any new partner tenant must be added to this list, or the secret deleted, which gives v2 to every tenant by default.
- After editing the secret, confirm the startup log line "active for tenants: …" lists every tenant. Validate the value without printing it: check its length and that it contains the tenant names.
- The user decided not to resend the old dead-lettered deliveries.
- The secret is shared by development and production. Production only picks up a change after a republish.

---
name: Webhook v2 tenant allowlist
description: Distinguish v2 activation from successful delivery to ArchiDoc.
---
Do not treat a missing allowlist entry as the proven cause of ArchiDoc 401s.

**Why:** Production startup confirmed v2 enabled for both partners on 2026-12-12. On 2026-12-15 ArchiDoc reported an explicit HMAC mismatch despite both headers being present and the timestamp passing validation. Neither a key mismatch nor a raw-body difference was proven.

**How to apply:**
- Any new partner tenant must be added to this list, or the secret deleted, which gives v2 to every tenant by default.
- Confirm activation via startup logs and acceptance separately via the delivery ledger. Never inspect secret values.
- The user decided not to resend the old dead-lettered deliveries.
- Controlled ArchiDoc production verification permits only `envelope.sent`. Ordinary cancellation emits a decline and must not be used for test cleanup. Require explicit partner agreement on retirement before any live test.

**Why:** ArchiDoc may process a second event as a real business action. A synthetic title or dedicated mailbox is not evidence of approval.

- The secret is shared by development and production. Production only picks up a change after a republish.

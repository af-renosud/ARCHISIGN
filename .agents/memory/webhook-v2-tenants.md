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
- The secret is shared by development and production. Production only picks up a change after a republish.

ArchiDoc explicitly accepted `envelope.sent` followed by ordinary administrative `envelope.declined` on 15 December 2026 for an isolated project-independent verification. This supersedes the sent-only restriction. Draft creation and dispatch require separate administrator approvals.

**Why:** ArchiDoc's generic status may remain sent after closure. Verify the ArchiSign-specific declined status, distinct receipts and audit records rather than relying on the generic status.

---
name: Backup-restore drill and alert decisions
description: Non-obvious facts behind the monthly restore drill and admin alert emails.
---
- Table ids are identity columns: restoring with original ids needs `OVERRIDING SYSTEM VALUE`; drizzle inserts cannot do it, so the drill inserts via `json_populate_recordset`.
- The development database is shared with the pre-publish gate's browser-test server, so it holds many "E2E" envelopes whose signed files lived only in the throwaway test sandbox. Missing files in dev are expected; the drill reports them as WARN and FAILs only if no signed document verifies.
- As of Dec 2026 the only listed backup (Feb 2026) had no file in Object Storage, and the bucket had no backup objects at all: production had no restorable JSON backup.
- Alerts email only in production (or the sandbox outbox); in dev/tests they are logged, because the workspace Gmail connector would send real mail.
- Never call sendCompletionNotifications / sendFirmSigningNotification in tests without stubbing: their default sender is real Gmail.

- Backup format 2 reads all tables in one repeatable-read transaction so annotations/audit events never outnumber their envelopes; keep new sections optional in the drill so format-1 files still restore.

**Why:** found while building the drill and alerts (Dec 2026).
**How to apply:** keep these in mind when changing backups, the drill, or anything that sends email from tests.

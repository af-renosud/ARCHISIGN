---
name: Gmail notification permissions
description: Why office signing notifications must not depend on Gmail profile lookup.
---

Do not discover the office signing-notification recipient through Gmail profile access.

**Why:** A direct diagnostic returned HTTP 403 insufficient authentication scopes for users.getProfile, while sending a real test message through the same integration succeeded. Production office confirmations had been blocked before sending because the profile helper swallowed the error and returned null. The user chose an explicit office recipient instead.

**How to apply:** Keep signing-notification addressing independent of profile permissions. Do not request broader mailbox access merely to rediscover an explicitly supplied recipient. Distinguish provider acceptance from verified inbox delivery when reporting tests.

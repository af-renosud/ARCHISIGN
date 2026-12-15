---
name: Placement-review send fencing
description: Why field-layout mutations and placement approval must serialize with initial-send claims.
---

For an envelope whose sending depends on a placement-review state, every field-layout, PDF-layout, placement-mode, signer-list (add/remove signer), and approval mutation must lock the envelope row and commit its revision/state change in the same transaction as the mutation.

**Why:** A conditional send claim alone is insufficient if a field edit commits before review invalidation. A concurrent send can observe the old approved state in that gap and deliver invitations for an unreviewed layout.

**How to apply:** Any new route that changes signing geometry or its approval must use the same envelope-row lock and transaction boundary. Initial-send paths must keep a database-level conditional claim so they wait for an active mutation and re-evaluate the committed review revision. Because draft signers are mutable, send paths must reload signers after the claim and deliver to that list, never the pre-claim snapshot.

Partner dispatch must distinguish the send claim from actual mail acceptance. Never use the envelope status alone as evidence of successful invitation delivery.

**Why:** Production history included a sent webhook despite zero successful recipients in the corresponding dispatch. Timeouts can also hide a successful send; blind retries risk duplicate invitations.

**How to apply:** Preserve durable dispatch evidence across retries and restarts. For live verification, reconcile provider acceptance, the test mailbox and the receiver's event receipt separately.
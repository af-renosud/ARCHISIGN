---
name: ArchiDoc prepared signature pages
description: Agreed ownership and scope for plans without existing signature areas.
---

ArchiDoc prepares the complete PDF before creation, appending its own signature page with confirmed recipient identity, user-reviewed sign-off description, and unique signer-specific text anchors. Original drawing content, dimensions, rotation and scale must remain unchanged; existing reliable PV anchor workflows remain unchanged.

**Why:** The user chose the existing anchor workflow instead of broader ArchiSign redevelopment.

**How to apply:** Do not implement ArchiSign appended-page generation, draft PDF replacement, or new partner review/approval APIs for this use case without a new request. Preserve placement safeguards and stop dispatch on blocking placement results. Verification must use isolated tests or a non-dispatch validation route, not production test-envelope creation or invitations without authorization.

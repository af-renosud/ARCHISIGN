---
name: Privacy-safe diagnostics
description: Privacy hardening boundaries for ordinary logs versus signing and access audit records.
---

Keep ordinary failure diagnostics limited to internal record IDs or fixed reason codes, rather than masked emails or raw provider errors. Preserve intentional audit records when fixing console-log exposure.

**Why:** Even a masked email retains personal/domain information, and provider errors can repeat recipient addresses in messages or nested request/response data. Audit records serve a separate accountability purpose; removing their actor identity would change application behavior beyond logging hardening.

**How to apply:** Inspect every argument to an affected console call, not just its message template. Do not treat response-body redaction as protection for ad-hoc console calls.

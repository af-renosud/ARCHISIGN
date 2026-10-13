---
name: Document review decisions
description: Approved admin review direction and PDF.js browser compatibility constraint
---

The user approved the Compact review design: keep document access compact in the envelope overview and open a focused reader on demand.

**Why:** The user found large, permanently visible PDF viewers dominant and clunky. They chose Compact review over split-view and list-side preview alternatives.

**How to apply:** Preserve this review-first hierarchy in future admin document changes. Keep signed/original access and the separate signing-certificate action; do not introduce permanent full-height previews again without approval.

Use the PDF.js compatibility (`legacy`) build for both the reader and its worker when supporting older Chromium/Safari.

**Why:** The standard PDF.js 5 build rejected otherwise valid PDFs with `hashOriginal.toHex is not a function` in the workspace's Chromium 138. The compatibility worker supplies the missing typed-array API. This was a browser capability problem, not a corrupt PDF.

**How to apply:** Keep library and worker versions/build families aligned. Exercise real generated PDF bytes in browser tests after PDF.js upgrades; a successful TypeScript build or an illustrative HTML preview cannot catch this failure.

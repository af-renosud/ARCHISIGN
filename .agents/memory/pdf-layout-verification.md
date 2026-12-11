---
name: PDF layout verification
description: Standard-font metrics pitfall discovered while testing certificate overflow.
---

Do not rely solely on whole-string pdf-lib standard-font width measurements to prove text fits.

**Why:** Certificate stress tests found that Helvetica whole-string measurements included kerning adjustments not reflected in emitted glyph advances. Both PDF.js and PyMuPDF detected real right-margin overflow of roughly one point despite the measured string fitting.

**How to apply:** Measure emitted glyph advances when laying out standard-font text, then verify actual PDF text coordinates and rendered pages. Include long unbroken emails/references and multi-page values. In text-preservation tests, reconstruct each column separately: extraction order interleaves neighboring cells and page footers.

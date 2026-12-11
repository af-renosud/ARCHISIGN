---
name: Signed-PDF reference determinism
description: What makes stamped PDFs non-deterministic and how the reference/integrity regression suites cope; rules for regenerating fixtures.
---
Stamped output is only byte-repeatable when TZ=UTC, Date is frozen and Math.random is seeded during stamping. pdf-lib writes the current date into Creation/ModDate and uses Math.random for font resource suffixes; the authentication id hashes `Date.toString()` (TZ-dependent) and `toLocaleDateString` is TZ-dependent too.

**Why:** without the freeze the document hash and certificate text change every run, so references cannot be compared.

**How to apply:**
- Compare references on extracted facts (geometry within tolerance, certificate text with hashes normalised, rendered pixels with a small changed-pixel budget), never on exact stamped bytes or hashes — pdf-lib upgrades legitimately change bytes.
- Rendering uses pdfjs legacy + @napi-rs/canvas (pdfjs optional dependency) with disableFontFace, so no system fonts or poppler are needed on CI.
- Regenerate only via the documented script after an intentional output change. The archive of "already signed" PDFs is append-only: never rewrite those files, since they stand in for documents already in the vault.
- There is no runtime body-hash recomputation (the final file is re-saved after hashing), so integrity checks verify the bindings: file fingerprint, keyword marker hash/envelope, and hash printed on the certificate.
- Partner contract schemas are strict; additive response fields need the schema (and a contract rev) updated in the same change.

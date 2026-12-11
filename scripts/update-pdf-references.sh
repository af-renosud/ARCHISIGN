#!/bin/bash
# Regenerate the known-good signed-PDF references after an INTENTIONAL change
# to the stamping or certificate output.
#
#   ./scripts/update-pdf-references.sh
#
# Rewrites server/services/__tests__/fixtures/signed-pdf/<case>/ (expected.json
# and page-N.png) from the current code, then re-runs the comparison. Review the
# image changes in the diff before committing. Archived signed documents in
# fixtures/signed-pdf/archive/ are never overwritten: only missing entries are
# added, because they stand in for documents that were already signed.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "Regenerating signed-PDF references from the current stamping code..."
UPDATE_PDF_REFERENCES=1 npx tsx --test \
  server/services/__tests__/signedPdfReference.test.ts \
  server/services/__tests__/signedPdfIntegrity.test.ts

echo "Verifying the regenerated references..."
npx tsx --test \
  server/services/__tests__/signedPdfReference.test.ts \
  server/services/__tests__/signedPdfIntegrity.test.ts

echo "Done. Review and commit server/services/__tests__/fixtures/signed-pdf/."

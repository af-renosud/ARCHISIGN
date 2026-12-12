import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as PdfService from "../../PdfService";
import * as certificatePdf from "../certificatePdf";
import * as signatureFonts from "../signatureFonts";
import * as pageGeometry from "../pageGeometry";
import * as textAnchors from "../textAnchors";

// PdfService.ts was split into services/pdf/*. Callers still import from
// PdfService, so its public exports must stay exactly as they were and point
// at the moved implementations.

const EXPECTED_EXPORTS = [
  "ANCHOR_DEFAULT_BOX",
  "ANCHOR_MAX_MATCHES_PER_ANCHOR",
  "ANCHOR_MAX_MATCHES_PER_ENVELOPE",
  "FOOTER_INITIAL_BOX",
  "FOOTER_INITIAL_GAP",
  "FOOTER_INITIAL_LAST_PAGE_BASE_Y",
  "FOOTER_INITIAL_MARGIN",
  "MAX_SIGNATURE_FONT_SIZE",
  "SIGNATURE_BLOCK_HEX",
  "computeFooterInitialPlacements",
  "fitSignatureFontSize",
  "getAllPageSizes",
  "getPageCount",
  "getPageSize",
  "renderCertificatePdf",
  "resolveAnchorPlacements",
  "resolveExactTextPlacements",
  "stampSignedPdf",
  "stripCertificatePages",
];

test("PdfService keeps exactly its pre-split public exports", () => {
  assert.deepEqual(Object.keys(PdfService).sort(), [...EXPECTED_EXPORTS].sort());
});

test("PdfService re-exports point at the moved modules", () => {
  assert.equal(PdfService.renderCertificatePdf, certificatePdf.renderCertificatePdf);
  assert.equal(PdfService.fitSignatureFontSize, signatureFonts.fitSignatureFontSize);
  assert.equal(PdfService.getPageCount, pageGeometry.getPageCount);
  assert.equal(PdfService.stripCertificatePages, pageGeometry.stripCertificatePages);
  assert.equal(PdfService.computeFooterInitialPlacements, pageGeometry.computeFooterInitialPlacements);
  assert.equal(PdfService.resolveAnchorPlacements, textAnchors.resolveAnchorPlacements);
  assert.equal(PdfService.resolveExactTextPlacements, textAnchors.resolveExactTextPlacements);
});

test("signature fonts load from server/fonts and are cached", () => {
  const script = signatureFonts.loadScriptFont();
  const signature = signatureFonts.loadSignatureFont();
  assert.ok(script.length > 1000);
  assert.ok(signature.length > 1000);
  assert.equal(signatureFonts.loadScriptFont(), script);
  assert.equal(signatureFonts.loadSignatureFont(), signature);
});

test("stripping uses the shared certificate marker written by the certificate module", async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i++) doc.addPage([595, 842]);
  doc.setKeywords([`${certificatePdf.CERT_MARKER_PREFIX}2`]);
  const stripped = await PdfService.stripCertificatePages(Buffer.from(await doc.save()));
  assert.equal(stripped.removedPages, 2);
  assert.equal(stripped.pageCount, 1);
});

test("standalone certificate renders with the standalone marker", async () => {
  const bytes = await PdfService.renderCertificatePdf({
    envelopeId: 1,
    subject: "Surface test",
    status: "signed",
    firmName: "Test firm",
    totalDocumentPages: 1,
    signatureCount: 1,
    initialCount: 0,
    signers: [{ id: 1, fullName: "Signer", email: "signer@example.test", signedAt: new Date(0) }],
    auditEvents: [],
    envelopeCreatedAt: new Date(0),
  }, "abc");
  const doc = await PDFDocument.load(bytes);
  assert.ok(doc.getPageCount() >= 1);
  assert.match(doc.getKeywords() ?? "", new RegExp(`${certificatePdf.CERT_MARKER_PREFIX}standalone`));
});

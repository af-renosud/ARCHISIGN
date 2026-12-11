/**
 * Integrity regression for already-signed documents.
 *
 * fixtures/signed-pdf/archive/ holds signed PDFs produced by earlier stamping
 * code, with the fingerprint and document hash recorded when they were
 * archived. These files are never regenerated: they stand in for documents
 * already in the vault. Stamping-code changes must keep their hash checks
 * passing and must keep the current code able to read, strip and re-stamp
 * them.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { stampSignedPdf, stripCertificatePages } from "../PdfService";
import {
  ARCHIVE_DIR,
  buildReferenceOutputs,
  sha256,
  UPDATE_REFERENCES,
  verifyArchivedSignedPdf,
  withFrozenEnvironment,
  type ArchiveEntry,
  type ReferenceCaseName,
} from "./helpers/signedPdfReference";

const MANIFEST = path.join(ARCHIVE_DIR, "manifest.json");
const ARCHIVED_CASES: ReferenceCaseName[] = ["single-signer", "initials", "continuation-chain"];

let entries: ArchiveEntry[] = [];
const files = new Map<string, Uint8Array>();

before(async () => {
  const existing: ArchiveEntry[] = existsSync(MANIFEST) ? JSON.parse(await readFile(MANIFEST, "utf8")) : [];
  if (UPDATE_REFERENCES) {
    // Only add missing entries; archived documents are never rewritten.
    const missing = ARCHIVED_CASES.filter((c) => !existing.some((e) => e.case === c));
    if (missing.length > 0) {
      const outputs = await buildReferenceOutputs();
      await mkdir(ARCHIVE_DIR, { recursive: true });
      for (const name of missing) {
        const out = outputs.get(name)!;
        const doc = await PDFDocument.load(out.signedPdfBytes);
        const certificatePages = Number(String(doc.getKeywords()).match(/archisign-cert-v1:(\d+)/)![1]);
        const file = `${name}-${new Date().toISOString().slice(0, 10)}.pdf`;
        await writeFile(path.join(ARCHIVE_DIR, file), out.signedPdfBytes);
        existing.push({
          file,
          case: name,
          envelopeId: out.envelopeId,
          sha256: sha256(out.signedPdfBytes),
          documentHash: out.documentHash,
          bodyPages: out.bodyPages,
          certificatePages,
          archivedAt: new Date().toISOString(),
        });
      }
      await writeFile(MANIFEST, JSON.stringify(existing, null, 2) + "\n");
    }
  }
  entries = existing;
  for (const entry of entries) {
    files.set(entry.file, new Uint8Array(await readFile(path.join(ARCHIVE_DIR, entry.file))));
  }
});

test("archive of previously signed documents is present", () => {
  assert.ok(entries.length >= ARCHIVED_CASES.length, `expected archived signed documents in ${MANIFEST}`);
});

test("every archived signed document still passes its hash checks", async () => {
  for (const entry of entries) {
    const problems = await verifyArchivedSignedPdf(files.get(entry.file)!, entry);
    assert.deepEqual(problems, [], `${entry.file}: ${problems.join("; ")}`);
  }
});

test("hash checks detect tampering with an archived document", async () => {
  const entry = entries[0];
  const original = files.get(entry.file)!;

  const flipped = new Uint8Array(original);
  const at = Math.floor(flipped.length / 2);
  flipped[at] = flipped[at] ^ 0xff;
  assert.ok((await verifyArchivedSignedPdf(flipped, entry)).length > 0, "a changed byte is detected");

  const relabelled = await PDFDocument.load(original);
  relabelled.setKeywords([`archisign-cert-v1:${entry.certificatePages}`, `envelope:${entry.envelopeId}`, `hash:${"0".repeat(64)}`]);
  const relabelledProblems = await verifyArchivedSignedPdf(await relabelled.save(), { ...entry, sha256: "" });
  assert.ok(relabelledProblems.includes("embedded document hash does not match the recorded hash"));

  const wrongRecord = await verifyArchivedSignedPdf(original, { ...entry, documentHash: "f".repeat(64) });
  assert.ok(wrongRecord.length > 0, "a record whose hash differs from the document is detected");
});

test("current code strips certificate pages from archived documents (continuation path)", async () => {
  for (const entry of entries) {
    const stripped = await stripCertificatePages(Buffer.from(files.get(entry.file)!));
    assert.equal(stripped.removedPages, entry.certificatePages, `${entry.file}: certificate pages removed`);
    assert.equal(stripped.pageCount, entry.bodyPages, `${entry.file}: signed body pages kept`);
    const keywords = String((await PDFDocument.load(stripped.pdfBytes)).getKeywords() ?? "");
    assert.ok(!/archisign-cert-v1:/.test(keywords), `${entry.file}: marker cleared`);
  }
});

test("current code re-stamps archived documents without compounding certificate pages", async () => {
  for (const entry of entries) {
    const restamped = await withFrozenEnvironment(() => stampSignedPdf(
      Buffer.from(files.get(entry.file)!),
      [],
      entry.envelopeId,
      "admin_placed",
      {
        envelopeId: entry.envelopeId,
        subject: "Archived document re-stamp",
        status: "Completed",
        firmName: "Reference Architecture Practice",
        totalDocumentPages: entry.bodyPages,
        signatureCount: 0,
        initialCount: 0,
        signers: [],
        auditEvents: [],
        envelopeCreatedAt: new Date("2026-05-20T09:00:00Z"),
      },
    ));
    const doc = await PDFDocument.load(restamped.signedPdfBytes);
    const certPages = Number(String(doc.getKeywords()).match(/archisign-cert-v1:(\d+)/)![1]);
    assert.equal(doc.getPageCount(), entry.bodyPages + certPages, `${entry.file}: only one certificate after re-stamp`);
  }
});

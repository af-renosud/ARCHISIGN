/**
 * Known-good signed-PDF reference helpers.
 *
 * Builds a fixed set of reference envelopes, stamps them with the current
 * PdfService code inside a frozen clock / seeded random environment, and
 * extracts comparable facts (page counts, stamped-field geometry, certificate
 * text, rendered page images). Expected results live under
 * `server/services/__tests__/fixtures/signed-pdf/` and are only rewritten by
 * the explicit regenerate command (`./scripts/update-pdf-references.sh`).
 */
process.env.TZ = "UTC";

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream, rgb, StandardFonts } from "pdf-lib";
import {
  computeFooterInitialPlacements,
  getAllPageSizes,
  stampSignedPdf,
  stripCertificatePages,
  type EnvelopeCertificateContext,
  type SignaturePlacementMode,
} from "../../PdfService";

const require = createRequire(import.meta.url);

export const FIXTURE_DIR = path.join(process.cwd(), "server", "services", "__tests__", "fixtures", "signed-pdf");
export const ARCHIVE_DIR = path.join(FIXTURE_DIR, "archive");
export const DIFF_OUTPUT_DIR = path.join(process.cwd(), "generated-artifacts", "pdf-reference-diffs");
export const UPDATE_REFERENCES = process.env.UPDATE_PDF_REFERENCES === "1";

/** Positions and sizes may drift by this many PDF points before failing. */
export const GEOMETRY_TOLERANCE_PT = 0.5;
/** A pixel counts as changed when any channel differs by more than this. */
export const PIXEL_CHANNEL_THRESHOLD = 48;
/** A page fails when more than this fraction of its pixels changed. */
export const MAX_CHANGED_PIXEL_RATIO = 0.004;
export const BODY_RENDER_SCALE = 0.75;
export const CERTIFICATE_RENDER_SCALE = 0.5;

const FROZEN_NOW = "2026-06-01T12:00:00.000Z";
const A4: [number, number] = [595.28, 841.89];

// ---------------------------------------------------------------------------
// Deterministic environment
// ---------------------------------------------------------------------------

/**
 * pdf-lib stamps creation/modification dates and random font-subset suffixes.
 * Freeze both so the reference output (and its document hash) is repeatable.
 */
export async function withFrozenEnvironment<T>(fn: () => Promise<T>): Promise<T> {
  const RealDate = Date;
  const realRandom = Math.random;
  const fixed = RealDate.parse(FROZEN_NOW);
  class FrozenDate extends RealDate {
    constructor(value?: string | number | Date) {
      if (value === undefined) super(fixed);
      else super(value);
    }
    static now(): number {
      return fixed;
    }
  }
  let seed = 0x2f6b1d;
  globalThis.Date = FrozenDate as DateConstructor;
  Math.random = () => {
    // mulberry32
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  try {
    return await fn();
  } finally {
    globalThis.Date = RealDate;
    Math.random = realRandom;
  }
}

// ---------------------------------------------------------------------------
// Reference envelopes
// ---------------------------------------------------------------------------

type Annotation = Parameters<typeof stampSignedPdf>[1][number]["annotations"][number];
type SignerWithAnnotations = Parameters<typeof stampSignedPdf>[1][number];

interface ReferenceSigner {
  id: number;
  fullName: string;
  email: string;
  signedAt: Date;
}

export interface ReferenceOutput {
  name: string;
  envelopeId: number;
  signedPdfBytes: Uint8Array;
  documentHash: string;
  bodyPages: number;
  parentDocumentHash?: string;
}

async function makeBasePdf(title: string, pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let p = 1; p <= pageCount; p++) {
    const page = doc.addPage(A4);
    page.drawText(`${title} - page ${p} of ${pageCount}`, { x: 72, y: 780, size: 14, font: bold });
    for (let line = 0; line < 8; line++) {
      page.drawText(`Clause ${p}.${line + 1}: reference wording for regression rendering checks.`, {
        x: 72, y: 740 - line * 18, size: 10, font,
      });
    }
    page.drawRectangle({ x: 72, y: 420, width: 451, height: 120, borderWidth: 0.75, borderColor: rgb(0.35, 0.35, 0.35) });
  }
  return Buffer.from(await doc.save());
}

function certificateContext(
  envelopeId: number,
  subject: string,
  totalDocumentPages: number,
  signers: ReferenceSigner[],
  annotations: SignerWithAnnotations[],
  extra: Partial<EnvelopeCertificateContext> = {},
): EnvelopeCertificateContext {
  const all = annotations.flatMap((s) => s.annotations);
  const completedAt = signers.reduce((a, s) => (s.signedAt > a ? s.signedAt : a), signers[0].signedAt);
  return {
    envelopeId,
    subject,
    externalRef: `REF-${envelopeId}`,
    status: "Completed",
    origin: "archidoc",
    firmName: "Reference Architecture Practice",
    firmEmail: "office@reference.example",
    senderIpAddress: "203.0.113.10",
    timeZone: "UTC",
    totalDocumentPages,
    signatureCount: all.filter((a) => a.type === "signature").length,
    initialCount: all.filter((a) => a.type === "initial").length,
    envelopeCreatedAt: new Date("2026-05-20T09:00:00Z"),
    envelopeCompletedAt: completedAt,
    signers: signers.map((s, i) => ({
      id: s.id,
      fullName: s.fullName,
      email: s.email,
      signedAt: s.signedAt,
      sentAt: new Date("2026-05-20T10:00:00Z"),
      lastViewedAt: new Date(s.signedAt.getTime() - 120_000),
      otpIssuedAt: new Date(s.signedAt.getTime() - 300_000),
      otpVerifiedAt: new Date(s.signedAt.getTime() - 240_000),
      signerIpAddress: `198.51.100.${20 + i}`,
      signerUserAgent: "Mozilla/5.0 (Reference Test Browser)",
    })),
    auditEvents: [
      { eventType: "Envelope Sent", actorEmail: "admin@reference.example", ipAddress: "203.0.113.10", timestamp: new Date("2026-05-20T10:00:00Z") },
      ...signers.map((s) => ({ eventType: "Document signed", actorEmail: s.email, timestamp: s.signedAt })),
      { eventType: "Envelope completed", actorEmail: null, timestamp: completedAt },
    ],
    ...extra,
  };
}

function signature(page: number, x: number, y: number, width = 0.4): Annotation {
  return { pageNumber: page, xPos: x, yPos: y, width, height: null, type: "signature", value: null };
}

async function stampCase(
  name: string,
  envelopeId: number,
  base: Buffer,
  signers: ReferenceSigner[],
  annotations: Annotation[][],
  mode: SignaturePlacementMode,
  subject: string,
  extra: Partial<EnvelopeCertificateContext> = {},
): Promise<ReferenceOutput> {
  const withAnnotations: SignerWithAnnotations[] = signers.map((s, i) => ({
    signer: { id: s.id, fullName: s.fullName, signedAt: s.signedAt },
    annotations: annotations[i] ?? [],
  }));
  const bodyPages = (await getAllPageSizes(base)).length;
  const ctx = certificateContext(envelopeId, subject, bodyPages, signers, withAnnotations, extra);
  const { signedPdfBytes, documentHash } = await stampSignedPdf(base, withAnnotations, envelopeId, mode, ctx);
  return { name, envelopeId, signedPdfBytes, documentHash, bodyPages };
}

const ADA: ReferenceSigner = { id: 9001, fullName: "Ada Lovelace", email: "ada@client.example", signedAt: new Date("2026-05-25T11:54:29Z") };
const GRACE: ReferenceSigner = { id: 9002, fullName: "Grace Hopper", email: "grace@contractor.example", signedAt: new Date("2026-05-26T08:15:00Z") };
const ALAN: ReferenceSigner = { id: 9003, fullName: "Alan Turing", email: "alan@partner.example", signedAt: new Date("2026-05-28T16:40:10Z") };

export const REFERENCE_CASE_NAMES = [
  "single-signer",
  "multi-signer",
  "initials",
  "fixed-bottom",
  "continuation-chain",
] as const;
export type ReferenceCaseName = typeof REFERENCE_CASE_NAMES[number];

/** Build and stamp every reference envelope with the current code. */
export async function buildReferenceOutputs(): Promise<Map<ReferenceCaseName, ReferenceOutput>> {
  return withFrozenEnvironment(async () => {
    const out = new Map<ReferenceCaseName, ReferenceOutput>();

    const single = await stampCase(
      "single-signer", 7101, await makeBasePdf("Single signer agreement", 1), [ADA],
      [[signature(1, 0.1, 0.62), { pageNumber: 1, xPos: 0.62, yPos: 0.62, width: 0.2, height: 0.03, type: "date", value: "25/05/2026" }]],
      "admin_placed", "Single signer agreement",
    );
    out.set("single-signer", single);

    out.set("multi-signer", await stampCase(
      "multi-signer", 7102, await makeBasePdf("Two party contract", 2), [ADA, GRACE],
      [
        [signature(2, 0.08, 0.6, 0.4), { pageNumber: 2, xPos: 0.08, yPos: 0.86, width: 0.3, height: 0.03, type: "text", value: "Client representative" }],
        [signature(2, 0.52, 0.6, 0.4), { pageNumber: 2, xPos: 0.52, yPos: 0.86, width: 0.2, height: 0.03, type: "date", value: "26/05/2026" }],
      ],
      "admin_placed", "Two party contract",
    ));

    const initialsBase = await makeBasePdf("Initialled plan set", 3);
    const footer = computeFooterInitialPlacements(await getAllPageSizes(initialsBase), 2);
    const initialsFor = (index: number): Annotation[] => footer
      .filter((f) => f.signerIndex === index)
      .map((f) => ({ pageNumber: f.pageNumber, xPos: f.xPos, yPos: f.yPos, width: f.width, height: f.height, type: "initial" as const, value: null }));
    out.set("initials", await stampCase(
      "initials", 7103, initialsBase, [GRACE, ALAN],
      [
        [...initialsFor(0), signature(3, 0.08, 0.55, 0.4)],
        [...initialsFor(1), signature(3, 0.52, 0.55, 0.4)],
      ],
      "admin_placed", "Initialled plan set",
    ));

    out.set("fixed-bottom", await stampCase(
      "fixed-bottom", 7104, await makeBasePdf("Fixed placement quote", 2), [ALAN],
      [[{ pageNumber: 2, xPos: 0, yPos: 0, width: null, height: null, type: "signature", value: null }]],
      "fixed_bottom_centre", "Fixed placement quote",
    ));

    // Continuation: the signed single-signer document goes on for a further
    // signature. Certificate pages are stripped and the child pins the
    // parent's document hash.
    const stripped = await stripCertificatePages(Buffer.from(single.signedPdfBytes));
    const child = await stampCase(
      "continuation-chain", 7105, Buffer.from(stripped.pdfBytes), [GRACE],
      [[signature(1, 0.5, 0.82, 0.4)]],
      "admin_placed", "Single signer agreement - further signature",
      { parentEnvelopeId: single.envelopeId, parentDocumentHash: single.documentHash },
    );
    child.parentDocumentHash = single.documentHash;
    out.set("continuation-chain", child);

    return out;
  });
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

export interface TextItemFact { str: string; x: number; y: number; width: number; size: number }
export interface BoxFact { x: number; y: number; width: number; height: number }
export interface BodyPageFacts { page: number; width: number; height: number; texts: TextItemFact[]; boxes: BoxFact[] }

export interface ReferenceFacts {
  pageCount: number;
  bodyPages: number;
  certificatePages: number;
  keywords: string;
  body: BodyPageFacts[];
  certificateText: string[];
}

const round = (n: number) => Math.round(n * 100) / 100;

let pdfjsModule: any = null;
async function pdfjs(): Promise<any> {
  if (!pdfjsModule) pdfjsModule = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsModule;
}

const standardFontDataUrl = path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts") + path.sep;

export async function openPdf(bytes: Uint8Array): Promise<{ doc: any; destroy: () => Promise<void> }> {
  const lib = await pdfjs();
  const task = lib.getDocument({ data: new Uint8Array(bytes), standardFontDataUrl, disableFontFace: true, useSystemFonts: false });
  const doc = await task.promise;
  return { doc, destroy: () => task.destroy() };
}

/** Rectangles drawn by pdf-lib's drawRectangle: translate `cm` then a closed 4-point path. */
function extractBoxes(content: string): BoxFact[] {
  const boxes: BoxFact[] = [];
  const re = /1 0 0 1 (-?[\d.]+) (-?[\d.]+) cm\s+(?:1 0 0 1 0 0 cm\s+)*0 0 m\s+0 (-?[\d.]+) l\s+(-?[\d.]+) (-?[\d.]+) l\s+(-?[\d.]+) 0 l\s+h/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    boxes.push({ x: round(Number(m[1])), y: round(Number(m[2])), width: round(Number(m[4])), height: round(Number(m[3])) });
  }
  return boxes;
}

async function pageContentStream(pdf: PDFDocument, pageIndex: number): Promise<string> {
  const contents = pdf.getPage(pageIndex).node.Contents();
  if (!contents) return "";
  const streams = contents instanceof PDFArray
    ? contents.asArray().map((entry) => pdf.context.lookup(entry))
    : [contents];
  return streams
    .filter((stream): stream is PDFRawStream => stream instanceof PDFRawStream)
    .map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1"))
    .join("\n");
}

function hashPattern(hash: string): RegExp {
  return new RegExp(hash.split("").join("\\s*"), "g");
}

/** Replace byte-dependent hash values so certificate text compares on content. */
export function normaliseHashes(text: string, hashes: Record<string, string | undefined>): string {
  let out = text;
  for (const [label, hash] of Object.entries(hashes)) {
    if (!hash) continue;
    out = out.replace(hashPattern(hash), `<${label}>`);
    out = out.replace(new RegExp(hash.slice(0, 23).split("").join("\\s*") + "\\s*…", "g"), `<${label}:short>`);
  }
  return out;
}

async function pageLines(page: any): Promise<string> {
  const items = (await page.getTextContent()).items.filter((it: any) => typeof it.str === "string" && it.str.length > 0);
  const lines: Array<{ y: number; parts: Array<{ x: number; str: string }> }> = [];
  for (const it of items) {
    const y = Math.round(it.transform[5]);
    let line = lines.find((l) => Math.abs(l.y - y) <= 1);
    if (!line) { line = { y, parts: [] }; lines.push(line); }
    line.parts.push({ x: it.transform[4], str: it.str });
  }
  lines.sort((a, b) => b.y - a.y);
  return lines.map((l) => l.parts.sort((a, b) => a.x - b.x).map((p) => p.str).join(" ")).join("\n");
}

export async function extractFacts(output: ReferenceOutput): Promise<ReferenceFacts> {
  const pdf = await PDFDocument.load(output.signedPdfBytes);
  const keywordsRaw = String(pdf.getKeywords() ?? "");
  const marker = keywordsRaw.match(/archisign-cert-v1:(\d+)/);
  const certificatePages = marker ? Number(marker[1]) : 0;
  const pageCount = pdf.getPageCount();
  const hashes = { DOCUMENT_HASH: output.documentHash, PARENT_DOCUMENT_HASH: output.parentDocumentHash };

  const { doc, destroy } = await openPdf(output.signedPdfBytes);
  try {
    const body: BodyPageFacts[] = [];
    for (let p = 1; p <= pageCount - certificatePages; p++) {
      const page = await doc.getPage(p);
      const items = (await page.getTextContent()).items.filter((it: any) => typeof it.str === "string" && it.str.trim().length > 0);
      const { width, height } = pdf.getPage(p - 1).getSize();
      body.push({
        page: p,
        width: round(width),
        height: round(height),
        texts: items.map((it: any) => ({
          str: it.str,
          x: round(it.transform[4]),
          y: round(it.transform[5]),
          width: round(it.width),
          size: round(Math.hypot(it.transform[0], it.transform[1])),
        })),
        boxes: extractBoxes(await pageContentStream(pdf, p - 1)),
      });
      page.cleanup();
    }
    const certificateText: string[] = [];
    for (let p = pageCount - certificatePages + 1; p <= pageCount; p++) {
      const page = await doc.getPage(p);
      certificateText.push(normaliseHashes(await pageLines(page), hashes));
      page.cleanup();
    }
    return {
      pageCount,
      bodyPages: pageCount - certificatePages,
      certificatePages,
      keywords: normaliseHashes(keywordsRaw, hashes),
      body,
      certificateText,
    };
  } finally {
    await destroy();
  }
}

/** Whitespace-free text of every certificate page, for hash-binding checks. */
export async function certificateCompactText(bytes: Uint8Array, certificatePages: number): Promise<string[]> {
  const { doc, destroy } = await openPdf(bytes);
  try {
    const pages: string[] = [];
    for (let p = doc.numPages - certificatePages + 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const items = (await page.getTextContent()).items as any[];
      pages.push(items.map((it) => it.str || "").join("").replace(/\s+/g, ""));
      page.cleanup();
    }
    return pages;
  } finally {
    await destroy();
  }
}

// ---------------------------------------------------------------------------
// Geometry comparison
// ---------------------------------------------------------------------------

export function compareBodyGeometry(actual: BodyPageFacts[], expected: BodyPageFacts[]): string[] {
  const problems: string[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) <= GEOMETRY_TOLERANCE_PT;
  if (actual.length !== expected.length) {
    problems.push(`body page count ${actual.length} != expected ${expected.length}`);
    return problems;
  }
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i], e = expected[i];
    if (!near(a.width, e.width) || !near(a.height, e.height)) {
      problems.push(`page ${e.page}: size ${a.width}x${a.height} != ${e.width}x${e.height}`);
    }
    if (a.texts.length !== e.texts.length) {
      problems.push(`page ${e.page}: ${a.texts.length} text items != expected ${e.texts.length}`);
    }
    for (let t = 0; t < Math.min(a.texts.length, e.texts.length); t++) {
      const at = a.texts[t], et = e.texts[t];
      if (at.str !== et.str) problems.push(`page ${e.page} text ${t}: "${at.str}" != "${et.str}"`);
      else if (!near(at.x, et.x) || !near(at.y, et.y) || !near(at.width, et.width) || !near(at.size, et.size)) {
        problems.push(`page ${e.page} "${et.str}": moved to (${at.x}, ${at.y}) w${at.width} s${at.size}, expected (${et.x}, ${et.y}) w${et.width} s${et.size}`);
      }
    }
    if (a.boxes.length !== e.boxes.length) {
      problems.push(`page ${e.page}: ${a.boxes.length} boxes != expected ${e.boxes.length}`);
    }
    for (let b = 0; b < Math.min(a.boxes.length, e.boxes.length); b++) {
      const ab = a.boxes[b], eb = e.boxes[b];
      if (!near(ab.x, eb.x) || !near(ab.y, eb.y) || !near(ab.width, eb.width) || !near(ab.height, eb.height)) {
        problems.push(`page ${e.page} box ${b}: (${ab.x}, ${ab.y}, ${ab.width}x${ab.height}) != expected (${eb.x}, ${eb.y}, ${eb.width}x${eb.height})`);
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Rendering and image comparison
// ---------------------------------------------------------------------------

export interface RenderedPage { width: number; height: number; rgba: Uint8ClampedArray; png: Buffer }

export async function renderPages(bytes: Uint8Array, bodyPages: number): Promise<RenderedPage[]> {
  try {
    await import("@napi-rs/canvas");
  } catch (err) {
    throw new Error(
      "Rendered-image comparison needs @napi-rs/canvas (installed with pdfjs-dist as an optional dependency). "
      + "Run npm ci without --omit=optional.",
      { cause: err },
    );
  }
  const { doc, destroy } = await openPdf(bytes);
  try {
    const pages: RenderedPage[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: p <= bodyPages ? BODY_RENDER_SCALE : CERTIFICATE_RENDER_SCALE });
      const { canvas, context } = doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, canvas, viewport }).promise;
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      pages.push({ width: canvas.width, height: canvas.height, rgba: image.data, png: canvas.toBuffer("image/png") });
      page.cleanup();
    }
    return pages;
  } finally {
    await destroy();
  }
}

export async function decodePng(png: Buffer): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const image = await loadImage(png);
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, rgba: context.getImageData(0, 0, image.width, image.height).data };
}

export interface ImageDiff { changedPixels: number; ratio: number; diffPng: Buffer | null }

export async function compareImages(
  actual: { width: number; height: number; rgba: Uint8ClampedArray },
  expected: { width: number; height: number; rgba: Uint8ClampedArray },
): Promise<ImageDiff> {
  if (actual.width !== expected.width || actual.height !== expected.height) {
    return { changedPixels: Number.POSITIVE_INFINITY, ratio: 1, diffPng: null };
  }
  const { createCanvas } = await import("@napi-rs/canvas");
  const canvas = createCanvas(actual.width, actual.height);
  const context = canvas.getContext("2d");
  const diff = context.createImageData(actual.width, actual.height);
  let changed = 0;
  for (let i = 0; i < actual.rgba.length; i += 4) {
    const delta = Math.max(
      Math.abs(actual.rgba[i] - expected.rgba[i]),
      Math.abs(actual.rgba[i + 1] - expected.rgba[i + 1]),
      Math.abs(actual.rgba[i + 2] - expected.rgba[i + 2]),
    );
    const isChanged = delta > PIXEL_CHANNEL_THRESHOLD;
    if (isChanged) changed++;
    diff.data[i] = isChanged ? 255 : Math.round(expected.rgba[i] * 0.3 + 178);
    diff.data[i + 1] = isChanged ? 0 : Math.round(expected.rgba[i + 1] * 0.3 + 178);
    diff.data[i + 2] = isChanged ? 0 : Math.round(expected.rgba[i + 2] * 0.3 + 178);
    diff.data[i + 3] = 255;
  }
  context.putImageData(diff, 0, 0);
  const ratio = changed / (actual.width * actual.height);
  return { changedPixels: changed, ratio, diffPng: changed > 0 ? canvas.toBuffer("image/png") : null };
}

// ---------------------------------------------------------------------------
// Integrity (tamper-evidence) checks for archived signed documents
// ---------------------------------------------------------------------------

export interface ArchiveEntry {
  file: string;
  case: string;
  envelopeId: number;
  sha256: string;
  documentHash: string;
  bodyPages: number;
  certificatePages: number;
  archivedAt: string;
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * The hash checks a stored signed document must keep passing:
 * - the stored file still has the fingerprint recorded when it was archived;
 * - the embedded marker binds the envelope id and the recorded document hash;
 * - the certificate prints the same document hash (in full) and its short
 *   form on every certificate page footer;
 * - the certificate page count declared in the marker matches the file.
 */
export async function verifyArchivedSignedPdf(bytes: Uint8Array, entry: ArchiveEntry): Promise<string[]> {
  const problems: string[] = [];
  if (sha256(bytes) !== entry.sha256) problems.push("file fingerprint does not match the archived record");

  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(bytes);
  } catch (err) {
    problems.push(`file no longer parses as a PDF: ${(err as Error).message}`);
    return problems;
  }
  const keywords = String(pdf.getKeywords() ?? "");
  const marker = keywords.match(/archisign-cert-v1:(\d+)/);
  const hash = keywords.match(/hash:([0-9a-f]{64})/);
  const envelope = keywords.match(/envelope:(\d+)/);
  if (!marker) problems.push("certificate marker missing");
  if (!hash || hash[1] !== entry.documentHash) problems.push("embedded document hash does not match the recorded hash");
  if (!envelope || Number(envelope[1]) !== entry.envelopeId) problems.push("embedded envelope id does not match");
  const certPages = marker ? Number(marker[1]) : 0;
  if (certPages !== entry.certificatePages) problems.push(`marker declares ${certPages} certificate pages, expected ${entry.certificatePages}`);
  if (pdf.getPageCount() !== entry.bodyPages + entry.certificatePages) problems.push("page count changed");
  if (problems.length > 0) return problems;

  const pages = await certificateCompactText(bytes, certPages);
  if (!pages.join("").includes(entry.documentHash)) problems.push("certificate does not print the recorded document hash");
  const shortForm = entry.documentHash.slice(0, 23) + "…";
  pages.forEach((text, i) => {
    if (!text.includes(`doc-hash${shortForm}`)) problems.push(`certificate page ${i + 1} footer lacks the document hash`);
  });
  return problems;
}

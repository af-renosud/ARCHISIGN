import { createHash } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";
import { generateAuthenticationId } from "./SecurityService";

interface SignerData {
  id: number;
  fullName: string;
  signedAt: Date | string | null;
}

interface AnnotationData {
  pageNumber: number;
  xPos: number;
  yPos: number;
  width?: number | null;
  height?: number | null;
  type: "initial" | "signature" | "date" | "text";
  value: string | null;
}

interface SignerWithAnnotations {
  signer: SignerData;
  annotations: AnnotationData[];
}

export interface CertificateSigner {
  id: number;
  fullName: string;
  email: string;
  signedAt: Date | string | null;
  sentAt?: Date | string | null;
  resentAt?: Date | string | null;
  lastViewedAt?: Date | string | null;
  otpIssuedAt?: Date | string | null;
  otpVerifiedAt?: Date | string | null;
  signerIpAddress?: string | null;
  signerUserAgent?: string | null;
  adoptionNote?: string | null;
}

export interface CertificateAuditEvent {
  eventType: string;
  actorEmail?: string | null;
  ipAddress?: string | null;
  timestamp: Date | string;
}

export interface EnvelopeCertificateContext {
  envelopeId: number;
  subject: string;
  externalRef?: string | null;
  status: string;
  origin?: string | null;
  firmName: string;
  firmEmail?: string | null;
  senderIpAddress?: string | null;
  timeZone?: string | null;
  totalDocumentPages: number;
  signatureCount: number;
  initialCount: number;
  signers: CertificateSigner[];
  auditEvents: CertificateAuditEvent[];
  envelopeCreatedAt: Date | string;
  envelopeCompletedAt?: Date | string | null;
  /** Continuation lineage: set when this envelope was created from a signed parent. */
  parentEnvelopeId?: number | null;
  parentDocumentHash?: string | null;
}

interface Milestone {
  label: string;
  timestamp: Date | string | null;
  actor: string;
}

const CERT_MARKER_PREFIX = "archisign-cert-v1:";

let cachedScriptFont: Buffer | null = null;
let cachedSignatureFont: Buffer | null = null;

export const MAX_SIGNATURE_FONT_SIZE = 18;
export const SIGNATURE_BLOCK_HEX = "#0F2C59";

interface TextWidthFont {
  widthOfTextAtSize(text: string, size: number): number;
}

export function fitSignatureFontSize(
  font: TextWidthFont,
  text: string,
  availableWidth: number,
  maxSize = MAX_SIGNATURE_FONT_SIZE,
): number {
  if (!text || availableWidth <= 0 || maxSize <= 0) return maxSize;
  const widthAtMax = font.widthOfTextAtSize(text, maxSize);
  if (!Number.isFinite(widthAtMax) || widthAtMax <= availableWidth) return maxSize;
  const fittedSize = maxSize * (availableWidth / widthAtMax);
  return Number.isFinite(fittedSize) && fittedSize > 0 ? fittedSize : Number.MIN_VALUE;
}

function loadScriptFont(): Buffer {
  if (cachedScriptFont) return cachedScriptFont;
  cachedScriptFont = readFirstAvailableFont("DancingScript.ttf");
  return cachedScriptFont;
}

function loadSignatureFont(): Buffer {
  if (cachedSignatureFont) return cachedSignatureFont;
  cachedSignatureFont = readFirstAvailableFont("Satisfy-Regular.ttf");
  return cachedSignatureFont;
}

function readFirstAvailableFont(fileName: string): Buffer {
  const candidates = [
    join(process.cwd(), "dist", "fonts", fileName),
    join(process.cwd(), "server", "fonts", fileName),
  ];
  for (const fontPath of candidates) {
    try {
      return readFileSync(fontPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw new Error(`Required PDF font not found in: ${candidates.join(", ")}`);
}

export async function getPageCount(pdfBuffer: Buffer): Promise<number> {
  const { PDFDocument } = await import("pdf-lib");
  const pdfDoc = await PDFDocument.load(pdfBuffer);
  return pdfDoc.getPageCount();
}

/** Size (PDF points) of a single page; pageNumber is 1-based. */
export async function getPageSize(
  pdfBuffer: Buffer,
  pageNumber: number,
): Promise<{ width: number; height: number }> {
  const { PDFDocument } = await import("pdf-lib");
  const pdfDoc = await PDFDocument.load(pdfBuffer);
  const idx = Math.min(Math.max(pageNumber - 1, 0), pdfDoc.getPageCount() - 1);
  return pdfDoc.getPage(idx).getSize();
}

export type SignaturePlacementMode = "fixed_bottom_centre" | "admin_placed";

/**
 * Strip a previously-appended Archisign certificate from a signed PDF.
 *
 * Used when a signed document is sent on for further signature: the
 * continuation envelope's working document must not carry the parent's
 * certificate pages, otherwise admins could place fields on them and the
 * child's own re-stamp would silently drop those pages (stampSignedPdf strips
 * marker-tagged cert pages for idempotency). The parent's full evidence packet
 * remains untouched at the parent's own signedPdfUrl.
 *
 * Returns the document bytes without the trailing certificate pages (and with
 * the idempotency marker cleared), plus the resulting page count. When the
 * input carries no certificate marker it is returned unchanged.
 */
export async function stripCertificatePages(
  pdfBuffer: Buffer,
): Promise<{ pdfBytes: Uint8Array; pageCount: number; removedPages: number }> {
  const { PDFDocument } = await import("pdf-lib");
  const pdfDoc = await PDFDocument.load(pdfBuffer);
  const keywords = (() => {
    try { return pdfDoc.getKeywords() || ""; } catch { return ""; }
  })();
  const markerMatch = String(keywords).match(/archisign-cert-v1:(\d+)/);
  if (!markerMatch) {
    return { pdfBytes: new Uint8Array(pdfBuffer), pageCount: pdfDoc.getPageCount(), removedPages: 0 };
  }
  const certPages = Math.max(0, Math.min(pdfDoc.getPageCount() - 1, Number(markerMatch[1])));
  for (let i = 0; i < certPages; i++) {
    pdfDoc.removePage(pdfDoc.getPageCount() - 1);
  }
  try { pdfDoc.setKeywords([]); } catch { /* best-effort */ }
  const pdfBytes = await pdfDoc.save();
  return { pdfBytes, pageCount: pdfDoc.getPageCount(), removedPages: certPages };
}

/** Size (PDF points) of every page, in page order. */
export async function getAllPageSizes(
  pdfBuffer: Buffer,
): Promise<Array<{ width: number; height: number }>> {
  const { PDFDocument } = await import("pdf-lib");
  const pdfDoc = await PDFDocument.load(pdfBuffer);
  return pdfDoc.getPages().map((p) => p.getSize());
}

// ---------------------------------------------------------------------------
// Footer auto-placed initials
// ---------------------------------------------------------------------------

const MM_TO_PT = 2.83465;

/** Default footer initial box, PDF points. */
export const FOOTER_INITIAL_BOX = { width: 60, height: 28 };
/** Margin from the left/bottom page edges, PDF points. */
export const FOOTER_INITIAL_MARGIN = 12;
/** Horizontal/vertical gap between adjacent boxes, PDF points. */
export const FOOTER_INITIAL_GAP = 8;
/**
 * On the last page the fixed bottom-centre signature zone (10 mm padding +
 * 96 pt box, per stampSignedPdf) must stay clear, so the initials row is
 * lifted above it.
 */
export const FOOTER_INITIAL_LAST_PAGE_BASE_Y =
  10 * MM_TO_PT + 96 + FOOTER_INITIAL_GAP;

export interface FooterInitialPlacement {
  /** 0-based index into the envelope's signer list. */
  signerIndex: number;
  /** 1-based page number. */
  pageNumber: number;
  /** Normalized top-left-origin fractions — the annotation convention. */
  xPos: number;
  yPos: number;
  width: number;
  height: number;
}

/**
 * Pure geometry: one initial box per signer in the footer of every page,
 * side-by-side from the bottom-left corner, wrapping upward if the row
 * exceeds the page width. On the last page the row sits above the fixed
 * bottom-centre signature zone so the two never overlap.
 */
export function computeFooterInitialPlacements(
  pageSizes: Array<{ width: number; height: number }>,
  signerCount: number,
): FooterInitialPlacement[] {
  const placements: FooterInitialPlacement[] = [];
  if (signerCount <= 0 || pageSizes.length === 0) return placements;
  const { width: w, height: h } = FOOTER_INITIAL_BOX;

  for (let p = 0; p < pageSizes.length; p++) {
    const { width: pw, height: ph } = pageSizes[p];
    const isLastPage = p === pageSizes.length - 1;
    const baseY = isLastPage ? FOOTER_INITIAL_LAST_PAGE_BASE_Y : FOOTER_INITIAL_MARGIN;

    let x = FOOTER_INITIAL_MARGIN;
    let y = baseY;
    for (let s = 0; s < signerCount; s++) {
      if (x + w > pw - FOOTER_INITIAL_MARGIN && x > FOOTER_INITIAL_MARGIN) {
        // Wrap to a new row above the current one.
        x = FOOTER_INITIAL_MARGIN;
        y += h + FOOTER_INITIAL_GAP;
      }
      placements.push({
        signerIndex: s,
        pageNumber: p + 1,
        xPos: x / pw,
        yPos: Math.max(0, 1 - (y + h) / ph),
        width: w / pw,
        height: h / ph,
      });
      x += w + FOOTER_INITIAL_GAP;
    }
  }
  return placements;
}

// ---------------------------------------------------------------------------
// v1.5 anchor-based placement
// ---------------------------------------------------------------------------

/** Default anchored signature box, PDF points (matches the fixed-bottom box). */
export const ANCHOR_DEFAULT_BOX = { width: 260, height: 96 };
/** Hard cap on occurrences honoured per anchor string. */
export const ANCHOR_MAX_MATCHES_PER_ANCHOR = 20;
/** Hard cap on total anchored placements per envelope. */
export const ANCHOR_MAX_MATCHES_PER_ENVELOPE = 100;

export interface AnchorMatch {
  /** 1-based page number. */
  pageNumber: number;
  /** X of the match start, PDF points, origin bottom-left of the page. */
  x: number;
  /** Baseline Y of the matched text run, PDF points, origin bottom-left. */
  y: number;
  pageWidth: number;
  pageHeight: number;
}

/**
 * Search the PDF text layer for each anchor string and return every
 * occurrence (up to ANCHOR_MAX_MATCHES_PER_ANCHOR each), in page order.
 *
 * Matching is done per text line: items sharing a baseline are concatenated
 * (in x order) so anchors split across multiple text runs are still found.
 * The returned x is interpolated proportionally inside the run containing
 * the first character of the match.
 */
async function resolveTextPlacements(
  pdfBuffer: Buffer,
  anchors: string[],
  exactLine: boolean,
): Promise<Map<string, AnchorMatch[]>> {
  const results = new Map<string, AnchorMatch[]>();
  const wanted = Array.from(new Set(anchors.filter(a => a && a.length > 0)));
  for (const a of wanted) results.set(a, []);
  if (wanted.length === 0) return results;

  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBuffer),
    useSystemFonts: true,
  });
  const doc = await loadingTask.promise;

  try {
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
      const page = await doc.getPage(pageNo);
      const view = page.view; // [x0, y0, x1, y1] in PDF points
      const pageWidth = view[2] - view[0];
      const pageHeight = view[3] - view[1];
      const content = await page.getTextContent();

      type Run = { str: string; x: number; y: number; width: number };
      const runs: Run[] = [];
      for (const item of content.items as any[]) {
        if (typeof item?.str !== "string" || item.str.length === 0) continue;
        runs.push({
          str: item.str,
          x: item.transform[4],
          y: item.transform[5],
          width: typeof item.width === "number" ? item.width : 0,
        });
      }

      if (exactLine) {
        for (const text of wanted) {
          const bucket = results.get(text)!;
          for (const run of runs) {
            if (bucket.length >= ANCHOR_MAX_MATCHES_PER_ANCHOR) break;
            if (run.str.trim() !== text) continue;
            const idx = run.str.indexOf(text);
            const frac = run.str.length > 0 ? idx / run.str.length : 0;
            bucket.push({
              pageNumber: pageNo,
              x: run.x + frac * run.width - view[0],
              y: run.y - view[1],
              pageWidth,
              pageHeight,
            });
          }
        }
        page.cleanup();
        continue;
      }

      // Group runs into lines by (rounded) baseline y, then order by x.
      const lines = new Map<number, Run[]>();
      for (const r of runs) {
        const key = Math.round(r.y * 2) / 2;
        const arr = lines.get(key);
        if (arr) arr.push(r); else lines.set(key, [r]);
      }

      for (const lineRuns of Array.from(lines.values())) {
        lineRuns.sort((a, b) => a.x - b.x);
        let lineText = "";
        const charToRun: number[] = [];
        const charOffsetInRun: number[] = [];
        for (let ri = 0; ri < lineRuns.length; ri++) {
          for (let ci = 0; ci < lineRuns[ri].str.length; ci++) {
            charToRun.push(ri);
            charOffsetInRun.push(ci);
          }
          lineText += lineRuns[ri].str;
        }

        for (const anchor of wanted) {
          const bucket = results.get(anchor)!;
          let from = 0;
          while (bucket.length < ANCHOR_MAX_MATCHES_PER_ANCHOR) {
            const idx = lineText.indexOf(anchor, from);
            if (idx === -1) break;
            from = idx + anchor.length;
            const run = lineRuns[charToRun[idx]];
            const frac = run.str.length > 0 ? charOffsetInRun[idx] / run.str.length : 0;
            bucket.push({
              pageNumber: pageNo,
              x: run.x + frac * run.width - view[0],
              y: run.y - view[1],
              pageWidth,
              pageHeight,
            });
          }
        }
      }
      page.cleanup();
    }
  } finally {
    await loadingTask.destroy();
  }

  return results;
}

export async function resolveAnchorPlacements(
  pdfBuffer: Buffer,
  anchors: string[],
): Promise<Map<string, AnchorMatch[]>> {
  return resolveTextPlacements(pdfBuffer, anchors, false);
}

/**
 * Resolve only individual text runs whose trimmed content exactly equals a
 * requested string. This safely supports side-by-side columns on one baseline
 * while rejecting substring identity matches.
 */
export async function resolveExactTextPlacements(
  pdfBuffer: Buffer,
  texts: string[],
): Promise<Map<string, AnchorMatch[]>> {
  return resolveTextPlacements(pdfBuffer, texts, true);
}

function formatTs(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return "—";
  return dt.toISOString().replace("T", " ").replace(/\..*$/, " UTC");
}

function truncate(s: string, n: number): string {
  if (!s) return "";
  return s.length <= n ? s : s.substring(0, n - 1) + "…";
}

export async function stampSignedPdf(
  pdfBuffer: Buffer,
  signersWithAnnotations: SignerWithAnnotations[],
  envelopeId: number,
  signaturePlacementMode: SignaturePlacementMode = "fixed_bottom_centre",
  certificateContext?: EnvelopeCertificateContext,
): Promise<{ signedPdfBytes: Uint8Array; documentHash: string }> {
  const { PDFDocument, rgb, StandardFonts } = await import("pdf-lib");
  const fontkit = (await import("@pdf-lib/fontkit")).default;

  const pdfDoc = await PDFDocument.load(pdfBuffer);
  pdfDoc.registerFontkit(fontkit);

  // Idempotency: if the input already has a previously-appended certificate,
  // strip the trailing cert pages before re-rendering so callers can re-stamp
  // without compounding certificates.
  const existingKeywords = (() => {
    try { return pdfDoc.getKeywords() || ""; } catch { return ""; }
  })();
  const markerMatch = String(existingKeywords).match(/archisign-cert-v1:(\d+)/);
  if (markerMatch) {
    const certPages = Math.max(0, Math.min(pdfDoc.getPageCount(), Number(markerMatch[1])));
    for (let i = 0; i < certPages; i++) {
      pdfDoc.removePage(pdfDoc.getPageCount() - 1);
    }
  }

  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const signatureFont = await pdfDoc.embedFont(loadSignatureFont());

  let scriptFont;
  try {
    const scriptFontBytes = loadScriptFont();
    scriptFont = await pdfDoc.embedFont(scriptFontBytes);
  } catch (err) {
    console.warn("Failed to load script font, falling back to Helvetica:", err);
    scriptFont = null;
  }

  for (const { signer, annotations } of signersWithAnnotations) {
    for (const ann of annotations) {
      const pageIndex = ann.pageNumber - 1;
      if (pageIndex < 0 || pageIndex >= pdfDoc.getPageCount()) continue;

      const page = pdfDoc.getPage(pageIndex);
      const { width, height } = page.getSize();

      if (ann.type === "signature" && signer.signedAt) {
        const signedAt = new Date(signer.signedAt);
        const dateStr = signedAt.toLocaleDateString("en-GB", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
        });
        const authId = generateAuthenticationId(signer.id, envelopeId, signer.signedAt);

        const boxWidth = ann.width ? ann.width * width : 260;
        const padding = 8;
        const chosenSignatureFont = signatureFont;
        const sigNameSize = fitSignatureFontSize(
          chosenSignatureFont,
          signer.fullName,
          boxWidth - (padding * 2),
        );
        const signatureAreaHeight = MAX_SIGNATURE_FONT_SIZE + 4;
        const signatureSectionGap = 4;
        const metaLineHeight = 12;
        const metaLabelSize = 7;
        const titleSize = 8;
        const boxHeight = ann.height
          ? ann.height * height
          : signatureAreaHeight
            + signatureSectionGap
            + titleSize
            + (metaLineHeight * 3)
            + (padding * 2);
        const margin = 10;
        const signatureColor = rgb(15 / 255, 44 / 255, 89 / 255);

        let boxX: number;
        let boxY: number;
        if (signaturePlacementMode === "admin_placed") {
          boxX = ann.xPos * width;
          boxY = (1 - ann.yPos) * height - boxHeight;
        } else {
          const MM_TO_PT = 2.83465;
          const bottomPaddingPt = 10 * MM_TO_PT;
          boxX = (width - boxWidth) / 2;
          boxY = bottomPaddingPt;
        }
        boxX = Math.max(margin, Math.min(boxX, width - boxWidth - margin));
        boxY = Math.max(margin, Math.min(boxY, height - boxHeight - margin));

        page.drawRectangle({
          x: boxX,
          y: boxY,
          width: boxWidth,
          height: boxHeight,
          borderColor: signatureColor,
          borderWidth: 1.5,
          color: rgb(1, 1, 1),
          opacity: 0.10,
          borderOpacity: 1,
        });

        const textX = boxX + padding;
        const signatureAreaTop = boxY + boxHeight - padding;
        const signatureVerticalInset = (MAX_SIGNATURE_FONT_SIZE - sigNameSize) / 2;
        let textY = signatureAreaTop - sigNameSize - signatureVerticalInset;

        page.drawText(signer.fullName, {
          x: textX,
          y: textY,
          size: sigNameSize,
          font: chosenSignatureFont,
          color: signatureColor,
        });

        const signatureLineY = signatureAreaTop - signatureAreaHeight;

        page.drawLine({
          start: { x: textX, y: signatureLineY },
          end: { x: boxX + boxWidth - padding, y: signatureLineY },
          thickness: 0.5,
          color: signatureColor,
        });

        textY = signatureLineY - signatureSectionGap - titleSize;

        page.drawText("DIGITAL ENVELOPE", {
          x: textX,
          y: textY,
          size: titleSize,
          font: fontBold,
          color: signatureColor,
        });
        textY -= metaLineHeight;

        page.drawText(`SIGNED BY: ${signer.fullName}`, {
          x: textX,
          y: textY,
          size: metaLabelSize,
          font: fontBold,
          color: signatureColor,
        });
        textY -= metaLineHeight;

        page.drawText(`DATE: ${dateStr}`, {
          x: textX,
          y: textY,
          size: metaLabelSize,
          font: fontBold,
          color: signatureColor,
        });
        textY -= metaLineHeight;

        page.drawText(`AUTHENTICATION: ${authId}`, {
          x: textX,
          y: textY,
          size: metaLabelSize,
          font: fontBold,
          color: signatureColor,
        });
      } else if (ann.type === "text") {
        const text = ann.value?.trim().replace(/\s+/g, " ");
        if (!text) continue;

        const boxWidthPt = (ann.width ?? 0.3) * width;
        const boxHeightPt = (ann.height ?? 0.04) * height;
        const boxLeftPt = ann.xPos * width;
        const boxBottomPt = (1 - ann.yPos) * height - boxHeightPt;
        const horizontalPadding = 4;
        const widthAtOnePoint = Math.max(0.001, font.widthOfTextAtSize(text, 1));
        const fontSize = Math.max(
          Number.MIN_VALUE,
          Math.min(12, boxHeightPt * 0.7, (boxWidthPt - horizontalPadding * 2) / widthAtOnePoint),
        );
        const textHeight = font.heightAtSize(fontSize);

        page.drawText(text, {
          x: boxLeftPt + horizontalPadding,
          y: boxBottomPt + Math.max(0, (boxHeightPt - textHeight) / 2),
          size: fontSize,
          font,
          color: rgb(0.12, 0.16, 0.23),
        });
      } else if (ann.type === "initial" || ann.type === "date") {
        const text =
          ann.type === "initial"
            ? (ann.value || signer.fullName.split(" ").map(n => n[0]).join("").toUpperCase())
            : (ann.value || "");
        if (!text) continue;

        const boxWidthPt =
          ann.width != null ? ann.width * width : (ann.type === "initial" ? 0.08 * width : 0.15 * width);
        const boxHeightPt =
          ann.height != null ? ann.height * height : (ann.type === "initial" ? 0.04 * height : 0.03 * height);
        const boxLeftPt = ann.xPos * width;
        const boxBottomPt = (1 - ann.yPos) * height - boxHeightPt;

        const chosenFont = scriptFont || font;
        const maxByHeight = boxHeightPt * 0.8;
        const maxByWidth = (boxWidthPt * 0.95) / Math.max(1, chosenFont.widthOfTextAtSize(text, 1));
        const fontSize = Math.max(6, Math.min(48, maxByHeight, maxByWidth));
        const textWidth = chosenFont.widthOfTextAtSize(text, fontSize);
        const textHeight = chosenFont.heightAtSize(fontSize);
        const textX = boxLeftPt + (boxWidthPt - textWidth) / 2;
        const textY = boxBottomPt + (boxHeightPt - textHeight) / 2;

        page.drawText(text, {
          x: textX,
          y: textY,
          size: fontSize,
          font: chosenFont,
          color: rgb(0.05, 0.05, 0.3),
        });
      } else {
        page.drawText(`[${ann.value || ""}]`, {
          x: ann.xPos * width,
          y: (1 - ann.yPos) * height,
          size: 7,
          font,
          color: rgb(0.1, 0.1, 0.5),
        });
      }
    }
  }

  // Hash the signed *body* before appending the certificate so the hash
  // printed on the certificate identifies the signed document content, not
  // the certificate-augmented file.
  const signedBodyBytes = await pdfDoc.save();
  const documentHash = createHash("sha256")
    .update(Buffer.from(signedBodyBytes))
    .digest("hex");

  // Re-load and append the certificate so the embedded hash refers to a
  // saveable, complete signed body.
  const finalDoc = await PDFDocument.load(signedBodyBytes);
  finalDoc.registerFontkit(fontkit);
  const finalFont = await finalDoc.embedFont(StandardFonts.Helvetica);
  const finalFontBold = await finalDoc.embedFont(StandardFonts.HelveticaBold);

  let certificatePagesAdded = 0;
  if (certificateContext) {
    // Two-pass render so the "Pages: X of Y" field on the certificate
    // can show the real total. First pass discards into a throwaway doc
    // purely to count pages; second pass writes into the real doc.
    const draftDoc = await PDFDocument.create();
    draftDoc.registerFontkit(fontkit);
    const draftFont = await draftDoc.embedFont(StandardFonts.Helvetica);
    const draftFontBold = await draftDoc.embedFont(StandardFonts.HelveticaBold);
    const draftCount = await renderCertificatePages(
      draftDoc,
      { ...certificateContext, envelopeId },
      draftFont,
      draftFontBold,
      documentHash,
      0,
    );

    certificatePagesAdded = await renderCertificatePages(
      finalDoc,
      { ...certificateContext, envelopeId },
      finalFont,
      finalFontBold,
      documentHash,
      draftCount,
    );

    // Embed marker so a later re-stamp can detect & strip our pages.
    try {
      finalDoc.setKeywords([
        `${CERT_MARKER_PREFIX}${certificatePagesAdded}`,
        `envelope:${envelopeId}`,
        `hash:${documentHash}`,
      ]);
    } catch {
      // Non-fatal — keywords are best-effort idempotency aid.
    }
  }

  const signedPdfBytes = await finalDoc.save();
  return { signedPdfBytes, documentHash };
}

/**
 * Render a standalone PDF containing ONLY the certificate pages — no signed
 * document body. Used by the admin "Download certificate" action so auditors
 * / insurers can be sent just the certificate without the underlying contract.
 *
 * For legacy envelopes signed before the certificate pipeline existed there is
 * no recorded `documentHash`; pass `undefined` and the integrity section will
 * surface a "—" placeholder so the structure of the certificate is stable.
 */
export async function renderCertificatePdf(
  ctx: EnvelopeCertificateContext,
  documentHash?: string | null,
): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const fontkit = (await import("@pdf-lib/fontkit")).default;

  const hashLabel = documentHash && documentHash.length > 0 ? documentHash : "—";

  // Two-pass render so the page footer can show the real "page X of Y" total.
  const draftDoc = await PDFDocument.create();
  draftDoc.registerFontkit(fontkit);
  const draftFont = await draftDoc.embedFont(StandardFonts.Helvetica);
  const draftFontBold = await draftDoc.embedFont(StandardFonts.HelveticaBold);
  const draftCount = await renderCertificatePages(draftDoc, ctx, draftFont, draftFontBold, hashLabel, 0);

  const finalDoc = await PDFDocument.create();
  finalDoc.registerFontkit(fontkit);
  const finalFont = await finalDoc.embedFont(StandardFonts.Helvetica);
  const finalFontBold = await finalDoc.embedFont(StandardFonts.HelveticaBold);
  await renderCertificatePages(finalDoc, ctx, finalFont, finalFontBold, hashLabel, draftCount);

  try {
    finalDoc.setTitle(`Certificate of Completion — Envelope ${ctx.envelopeId}`);
    finalDoc.setSubject(`Archisign Certificate — ${ctx.subject || ""}`);
    finalDoc.setKeywords([`${CERT_MARKER_PREFIX}standalone`, `envelope:${ctx.envelopeId}`]);
  } catch {
    // Best-effort metadata.
  }

  return await finalDoc.save();
}

function deriveMilestones(ctx: EnvelopeCertificateContext): Milestone[] {
  // Project the audit-event stream into the canonical milestone sequence
  // (Sent → Delivered → OTP verified → Signed → Completed). Missing rows
  // render as a placeholder so the structure of the certificate is stable
  // regardless of which events were captured.
  const events = [...ctx.auditEvents].sort((a, b) =>
    new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
  const matchEvent = (re: RegExp) => events.find((e) => re.test(e.eventType));

  const sentEvt = matchEvent(/sent|invitation/i);
  const deliveredEvt = matchEvent(/deliver/i);
  const completedEvt = matchEvent(/complete/i);

  const earliestOtpVerified = ctx.signers
    .map((s) => (s.otpVerifiedAt ? new Date(s.otpVerifiedAt).getTime() : null))
    .filter((t): t is number => t !== null)
    .sort((a, b) => a - b)[0];

  const latestSignedAt = ctx.signers
    .map((s) => (s.signedAt ? new Date(s.signedAt).getTime() : null))
    .filter((t): t is number => t !== null)
    .sort((a, b) => b - a)[0];

  return [
    {
      label: "Sent",
      timestamp: sentEvt ? sentEvt.timestamp : (ctx.envelopeCreatedAt ?? null),
      actor: sentEvt?.actorEmail || ctx.firmEmail || ctx.firmName,
    },
    {
      label: "Delivered",
      timestamp: deliveredEvt ? deliveredEvt.timestamp : null,
      actor: deliveredEvt?.actorEmail || "—",
    },
    {
      label: "OTP verified",
      timestamp: earliestOtpVerified ? new Date(earliestOtpVerified) : null,
      actor: ctx.signers.find((s) => s.otpVerifiedAt)?.email || "—",
    },
    {
      label: "Signed",
      timestamp: latestSignedAt ? new Date(latestSignedAt) : null,
      actor: ctx.signers.find((s) => s.signedAt)?.email || "—",
    },
    {
      label: "Completed",
      timestamp:
        ctx.envelopeCompletedAt ??
        (completedEvt ? completedEvt.timestamp : null) ??
        (latestSignedAt ? new Date(latestSignedAt) : null),
      actor: completedEvt?.actorEmail || ctx.firmEmail || ctx.firmName,
    },
  ];
}

async function renderCertificatePages(
  pdfDoc: any,
  ctx: EnvelopeCertificateContext,
  font: any,
  fontBold: any,
  documentHash: string,
  expectedTotalPages: number,
): Promise<number> {
  const { rgb } = await import("pdf-lib");

  const PAGE_WIDTH = 595.28;   // A4 portrait, points
  const PAGE_HEIGHT = 841.89;
  const MARGIN_X = 50;
  const MARGIN_TOP = 50;
  const MARGIN_BOTTOM = 60;
  const LINE = 12;
  const SMALL = 9;
  const BODY = 10;

  const timeZoneLabel = ctx.timeZone || "UTC";

  let page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let pagesAdded = 1;
  let y = PAGE_HEIGHT - MARGIN_TOP;

  // Standard-font drawText emits glyph advances without kerning, whereas
  // widthOfTextAtSize on a whole string includes kerning adjustments.
  const textWidth = (text: string, face: any, size: number) =>
    Array.from(text).reduce((width, character) => width + face.widthOfTextAtSize(character, size), 0);

  // PDF text has no automatic clipping or wrapping. Measure the actual font,
  // including long unbroken tokens (emails, hashes, references and URLs).
  const wrap = (text: string, width: number, size = SMALL, bold = false): string[] => {
    const face = bold ? fontBold : font;
    const result: string[] = [];
    for (const paragraph of text.split(/\r?\n/)) {
      let line = "";
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        const candidate = line ? `${line} ${word}` : word;
        if (textWidth(candidate, face, size) <= width) {
          line = candidate;
          continue;
        }
        if (line) result.push(line);
        line = "";
        for (const character of word) {
          if (line && textWidth(line + character, face, size) > width) {
            result.push(line);
            line = "";
          }
          line += character;
        }
      }
      result.push(line);
    }
    return result;
  };

  const drawPageFooter = () => {
    const totalLabel = expectedTotalPages > 0 ? String(expectedTotalPages) : "?";
    const suffix = ` · Certificate of Completion · page ${pagesAdded} of ${totalLabel} · doc-hash ${truncate(documentHash, 24)}`;
    let prefix = `Envelope ${ctx.envelopeId} · ${ctx.firmName}`.replace(/\s+/g, " ");
    const available = PAGE_WIDTH - 2 * MARGIN_X;
    if (textWidth(prefix + suffix, font, 7) > available) {
      while (prefix && textWidth(prefix + "…" + suffix, font, 7) > available) {
        prefix = prefix.slice(0, -1);
      }
      prefix += "…";
    }
    page.drawText(
      prefix + suffix,
      { x: MARGIN_X, y: MARGIN_BOTTOM - 25, size: 7, font, color: rgb(0.4, 0.4, 0.4) },
    );
  };

  const ensureSpace = (needed: number) => {
    if (y - needed < MARGIN_BOTTOM) {
      drawPageFooter();
      page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      pagesAdded += 1;
      y = PAGE_HEIGHT - MARGIN_TOP;
    }
  };

  const drawText = (
    text: string,
    opts: { size?: number; bold?: boolean; color?: [number, number, number]; x?: number } = {},
  ) => {
    const size = opts.size ?? BODY;
    page.drawText(text, {
      x: opts.x ?? MARGIN_X,
      y,
      size,
      font: opts.bold ? fontBold : font,
      color: rgb(...(opts.color ?? [0.1, 0.1, 0.1])),
    });
  };

  const drawHr = () => {
    page.drawLine({
      start: { x: MARGIN_X, y: y + 2 },
      end: { x: PAGE_WIDTH - MARGIN_X, y: y + 2 },
      thickness: 0.5,
      color: rgb(0.7, 0.7, 0.7),
    });
  };

  type Cell = { text: string; x: number; width: number; bold?: boolean };
  const drawRow = (cells: Cell[], size = SMALL, color?: [number, number, number]) => {
    const wrapped = cells.map(cell => wrap(cell.text, cell.width, size, cell.bold));
    const count = Math.max(...wrapped.map(lines => lines.length));
    const lineHeight = Math.max(LINE, size + 3);
    // Keep ordinary rows together. Very tall values may continue on the next
    // page, but each physical line is still checked against the bottom margin.
    ensureSpace(Math.min(count * lineHeight, PAGE_HEIGHT - MARGIN_TOP - MARGIN_BOTTOM));
    for (let i = 0; i < count; i++) {
      ensureSpace(lineHeight);
      cells.forEach((cell, index) => {
        if (wrapped[index][i]) {
          drawText(wrapped[index][i], { x: cell.x, size, bold: cell.bold, color });
        }
      });
      y -= lineHeight;
    }
  };
  const paragraph = (text: string, size = SMALL, bold = false, color?: [number, number, number]) =>
    drawRow([{ text, x: MARGIN_X, width: PAGE_WIDTH - 2 * MARGIN_X, bold }], size, color);
  const detailRow = (label: string, value: string) => drawRow([
    { text: label, x: MARGIN_X, width: 102, bold: true },
    { text: value, x: MARGIN_X + 110, width: PAGE_WIDTH - 2 * MARGIN_X - 110 },
  ]);

  // Title
  drawText("Certificate of Completion", { size: 18, bold: true });
  y -= 22;
  paragraph(`Issued by ${ctx.firmName}`, SMALL, false, [0.4, 0.4, 0.4]);
  y -= 6;
  drawHr();
  y -= 14;

  const originator = ctx.firmEmail ? `${ctx.firmName} <${ctx.firmEmail}>` : ctx.firmName;
  const totalCertPagesLabel = expectedTotalPages > 0 ? `${expectedTotalPages}` : "1";

  // Header summary — two columns
  const colX2 = PAGE_WIDTH / 2 + 10;
  const header: Array<[string, string, string, string]> = [
    [`Envelope ID:`, String(ctx.envelopeId), `Status:`, ctx.status],
    [`Subject:`, ctx.subject || "", `Origin:`, ctx.origin || "local"],
    [`External Ref:`, ctx.externalRef || "—", `Originator:`, originator],
    [`Sender IP:`, ctx.senderIpAddress || "—", `Time zone:`, timeZoneLabel],
    [`Document Pages:`, String(ctx.totalDocumentPages), `Signatures:`, String(ctx.signatureCount)],
    [`Initials:`, String(ctx.initialCount), `Created:`, formatTs(ctx.envelopeCreatedAt)],
    [`Completed:`, formatTs(ctx.envelopeCompletedAt ?? null), `Certificate Pages:`, totalCertPagesLabel],
  ];
  for (const [l1, v1, l2, v2] of header) {
    drawRow([
      { text: l1, x: MARGIN_X, width: 85, bold: true },
      { text: v1, x: MARGIN_X + 90, width: colX2 - MARGIN_X - 102 },
      { text: l2, x: colX2, width: 85, bold: true },
      { text: v2, x: colX2 + 90, width: PAGE_WIDTH - MARGIN_X - colX2 - 90 },
    ]);
  }

  // Continuation lineage — bind this certificate to the parent evidence chain.
  if (ctx.parentEnvelopeId) {
    ensureSpace(LINE * 2 + 6);
    paragraph(`Continuation of Envelope ${ctx.parentEnvelopeId}`, SMALL, true, [0.5, 0.2, 0]);
    paragraph(
      `Parent signed-document SHA-256: ${ctx.parentDocumentHash || "—"}`,
      8, false, [0.35, 0.35, 0.35],
    );
  }

  ensureSpace(50);
  y -= 8;
  drawHr();
  y -= 14;

  // Milestone timeline
  drawText("Milestones", { size: 12, bold: true });
  y -= 16;
  for (const m of deriveMilestones(ctx)) {
    drawRow([
      { text: m.label, x: MARGIN_X, width: 102, bold: true },
      { text: formatTs(m.timestamp), x: MARGIN_X + 110, width: 142 },
      { text: m.actor, x: MARGIN_X + 260, width: PAGE_WIDTH - 2 * MARGIN_X - 260 },
    ]);
  }

  ensureSpace(64);
  y -= 8;
  drawHr();
  y -= 14;

  // Per-signer blocks
  drawText("Signer Events", { size: 12, bold: true });
  y -= 16;
  for (const s of ctx.signers) {
    const authId = s.signedAt
      ? generateAuthenticationId(s.id, ctx.envelopeId, s.signedAt)
      : "—";
    const adoption =
      s.adoptionNote ||
      "Signer typed their name; Archisign rendered it as their signature graphic, which the signer adopted as their electronic signature.";

    const lines: Array<[string, string]> = [
      ["Name", s.fullName],
      ["Email", s.email],
      ["Security level", "Email + tokenised link, OTP verified"],
      ["Sent", formatTs(s.sentAt)],
      ["Resent", formatTs(s.resentAt ?? null)],
      ["Viewed", formatTs(s.lastViewedAt)],
      ["OTP issued", formatTs(s.otpIssuedAt)],
      ["OTP verified", formatTs(s.otpVerifiedAt)],
      ["Signed", formatTs(s.signedAt)],
      ["IP address", s.signerIpAddress || "—"],
      ["User agent", s.signerUserAgent || "—"],
      ["Authentication ID", authId],
    ];

    ensureSpace(42);
    paragraph(s.fullName, 11, true);
    for (const [k, v] of lines) {
      detailRow(k, v);
    }
    detailRow("Signature adoption", adoption);
    ensureSpace(20);
    y -= 6;
    drawHr();
    y -= 10;
  }

  // Envelope timeline from audit events (full ledger, for reference)
  ensureSpace(LINE * 3);
  drawText("Envelope Summary Events", { size: 12, bold: true });
  y -= 16;
  ensureSpace(LINE);
  drawText("Event", { size: SMALL, bold: true });
  page.drawText("Actor", { x: MARGIN_X + 180, y, size: SMALL, font: fontBold, color: rgb(0.1, 0.1, 0.1) });
  page.drawText("Timestamp", { x: MARGIN_X + 340, y, size: SMALL, font: fontBold, color: rgb(0.1, 0.1, 0.1) });
  y -= LINE;
  const eventsAsc = [...ctx.auditEvents].sort((a, b) => {
    const da = new Date(a.timestamp).getTime();
    const db = new Date(b.timestamp).getTime();
    return da - db;
  });
  for (const ev of eventsAsc) {
    drawRow([
      { text: ev.eventType, x: MARGIN_X, width: 172 },
      { text: ev.actorEmail || "—", x: MARGIN_X + 180, width: 152 },
      { text: formatTs(ev.timestamp), x: MARGIN_X + 340, width: PAGE_WIDTH - 2 * MARGIN_X - 340 },
    ]);
  }

  y -= 12;
  ensureSpace(80);
  drawHr();
  y -= 14;
  drawText("Document Integrity", { size: 11, bold: true });
  y -= 14;
  paragraph(`SHA-256 (signed body): ${documentHash}`);
  paragraph(
    "This certificate was generated by Archisign and is bound to the signed document by the hash above. Any modification to the signed body invalidates this hash.",
    SMALL, false, [0.35, 0.35, 0.35],
  );

  drawPageFooter();
  return pagesAdded;
}

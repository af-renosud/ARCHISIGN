import { createHash } from "crypto";
import { generateAuthenticationId } from "./SecurityService";
import { type EnvelopeCertificateContext, CERT_MARKER_PREFIX, renderCertificatePages } from "./pdf/certificatePdf";
import { MAX_SIGNATURE_FONT_SIZE, fitSignatureFontSize, loadScriptFont, loadSignatureFont } from "./pdf/signatureFonts";
import type { SignaturePlacementMode } from "./pdf/pageGeometry";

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

export {
  type CertificateSigner,
  type CertificateAuditEvent,
  type EnvelopeCertificateContext,
  renderCertificatePdf,
} from "./pdf/certificatePdf";
export { MAX_SIGNATURE_FONT_SIZE, SIGNATURE_BLOCK_HEX, fitSignatureFontSize } from "./pdf/signatureFonts";
export {
  getPageCount,
  getPageSize,
  type SignaturePlacementMode,
  stripCertificatePages,
  getAllPageSizes,
  FOOTER_INITIAL_BOX,
  FOOTER_INITIAL_MARGIN,
  FOOTER_INITIAL_GAP,
  FOOTER_INITIAL_LAST_PAGE_BASE_Y,
  type FooterInitialPlacement,
  computeFooterInitialPlacements,
} from "./pdf/pageGeometry";
export {
  ANCHOR_DEFAULT_BOX,
  ANCHOR_MAX_MATCHES_PER_ANCHOR,
  ANCHOR_MAX_MATCHES_PER_ENVELOPE,
  type AnchorMatch,
  resolveAnchorPlacements,
  resolveExactTextPlacements,
} from "./pdf/textAnchors";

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

    const certificatePagesAdded = await renderCertificatePages(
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

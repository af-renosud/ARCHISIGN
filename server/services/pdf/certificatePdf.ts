import { generateAuthenticationId } from "../SecurityService";

// Certificate of Completion: types, standalone certificate PDF and the page renderer used when stamping.
// Moved word for word from services/PdfService.ts, which re-exports the public API.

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

export const CERT_MARKER_PREFIX = "archisign-cert-v1:";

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

export async function renderCertificatePages(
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

import { storage } from "../storage";
import { loadEmailSettings, getGmailProfile } from "./NotificationService";
import type { EnvelopeCertificateContext } from "./PdfService";

// Shared certificate-context builder used by both the completion-stamping
// path (where the cert is appended to the signed PDF) and the standalone
// /certificate.pdf admin download. Kept outside PdfService per the
// architecture rule that PdfService stays a pure renderer with no storage
// or settings dependencies. Moved word for word from server/routes.ts.
export async function buildCertificateContext(envelopeId: number): Promise<EnvelopeCertificateContext | null> {
  const [emailCfg, fullEnvelope, allAnnotations, firmEmail] = await Promise.all([
    loadEmailSettings(),
    storage.getEnvelope(envelopeId),
    storage.getAnnotationsByEnvelope(envelopeId),
    getGmailProfile().catch(() => null),
  ]);
  if (!fullEnvelope) return null;
  const placedAnnotations = allAnnotations.filter((a) => a.placed);
  const auditEventsAll = fullEnvelope.auditEvents || [];
  const senderIp =
    auditEventsAll.find((e) => /sent|invitation|created/i.test(e.eventType))?.ipAddress || null;
  const completionTs = (fullEnvelope.signers || [])
    .map((s) => (s.signedAt ? new Date(s.signedAt).getTime() : 0))
    .reduce((a, b) => Math.max(a, b), 0);
  const allSigned = (fullEnvelope.signers || []).length > 0 &&
    fullEnvelope.signers.every((s) => !!s.signedAt);

  const certSigners = (fullEnvelope.signers || []).map((s) => {
    const signerEvents = auditEventsAll.filter((e) => e.actorEmail === s.email);
    const sentEvts = signerEvents
      .filter((e) => /sent|invitation|resent/i.test(e.eventType))
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    const firstSent = sentEvts[0];
    const resent = sentEvts.slice(1).pop();
    return {
      id: s.id,
      fullName: s.fullName,
      email: s.email,
      signedAt: s.signedAt,
      sentAt: firstSent?.timestamp || fullEnvelope.createdAt || null,
      resentAt: resent?.timestamp || null,
      lastViewedAt: s.lastViewedAt,
      otpIssuedAt: s.otpIssuedAt,
      otpVerifiedAt: s.otpVerifiedAt,
      signerIpAddress: s.signerIpAddress,
      signerUserAgent: s.signerUserAgent,
    };
  });

  return {
    envelopeId: fullEnvelope.id,
    subject: fullEnvelope.subject,
    externalRef: fullEnvelope.externalRef,
    status: allSigned ? "Completed" : fullEnvelope.status,
    origin: fullEnvelope.origin,
    firmName: emailCfg.firmName,
    firmEmail: firmEmail || null,
    senderIpAddress: senderIp,
    timeZone: "UTC",
    totalDocumentPages: fullEnvelope.totalPages,
    signatureCount: placedAnnotations.filter((a) => a.type === "signature").length,
    initialCount: placedAnnotations.filter((a) => a.type === "initial").length,
    signers: certSigners,
    auditEvents: auditEventsAll.map((e) => ({
      eventType: e.eventType,
      actorEmail: e.actorEmail,
      ipAddress: e.ipAddress,
      timestamp: e.timestamp,
    })),
    envelopeCreatedAt: fullEnvelope.createdAt,
    envelopeCompletedAt: completionTs ? new Date(completionTs) : null,
    parentEnvelopeId: fullEnvelope.parentEnvelopeId,
    parentDocumentHash: fullEnvelope.parentDocumentHash,
  };
}

import { signerAction } from "../middleware/envelopeActivity";
import type { Express } from "express";
import { storage } from "../storage";
import { downloadFile, streamFileToResponse } from "../fileStorage";
import { stampSignedPdf } from "../services/PdfService";
import { generateOtp, hashOtp, verifyOtp, generateAuthenticationId } from "../services/SecurityService";
import { sendOtpEmail, loadEmailSettings } from "../services/NotificationService";
import { asyncHandler } from "../middleware/asyncHandler";
import { completedInitialPages, signingFlow } from "../services/SigningFlowService";

/**
 * Signer-token routes, part 1: link info, verification code (request and
 * verify), document data, original PDF and review PDF. Protected by the
 * signer token and verification code, not the admin session.
 * Moved word for word from server/routes.ts. Registered directly on `app`
 * at the same point in registerRoutes, so route order and middleware are
 * unchanged (check with scripts/route-table.ts).
 */
export function registerSignerAccessRoutes(app: Express): void {
  app.get("/api/sign/:token/info", asyncHandler(async (req, res) => {
    const signer = await storage.getSignerByToken(req.params.token);
    if (!signer) return res.status(404).json({ message: "Invalid link" });

    const envelope = await storage.getEnvelope(signer.envelopeId);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });

    res.json({
      signerName: signer.fullName,
      signerEmail: signer.email,
      envelopeSubject: envelope.subject,
      verified: signer.otpVerified,
      signed: !!signer.signedAt,
    });
  }));

  app.post("/api/sign/:token/request-otp", signerAction(async (req, res) => {
    const signer = await storage.getSignerByToken(req.params.token);
    if (!signer) return res.status(404).json({ message: "Invalid link" });

    const OTP_COOLDOWN_MS = 60 * 1000;
    if (signer.otpIssuedAt) {
      const elapsed = Date.now() - new Date(signer.otpIssuedAt).getTime();
      if (elapsed < OTP_COOLDOWN_MS) {
        const retryAfter = Math.ceil((OTP_COOLDOWN_MS - elapsed) / 1000);
        res.setHeader("Retry-After", String(retryAfter));
        return res.status(429).json({
          message: "Please wait before requesting another code.",
          retryAfter,
        });
      }
    }

    const otp = generateOtp();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await storage.updateSigner(signer.id, {
      otpCode: hashOtp(otp),
      otpExpiresAt: expiresAt,
      otpIssuedAt: new Date(),
      otpAttempts: 0,
    });

    const envelope = await storage.getEnvelope(signer.envelopeId);
    const emailCfg = await loadEmailSettings();
    const baseUrl = `${req.protocol}://${req.get("host")}`;

    try {
      await sendOtpEmail(signer, envelope?.subject || "", otp, baseUrl, emailCfg, signer.envelopeId);
    } catch (err) {
      console.error("Failed to send OTP email:", err);
    }

    await storage.createAuditEvent({
      envelopeId: signer.envelopeId,
      eventType: "OTP requested",
      actorEmail: signer.email,
      ipAddress: req.ip || null,
      metadata: null,
    });

    res.json({ success: true });
  }));

  app.post("/api/sign/:token/verify-otp", signerAction(async (req, res) => {
    const signer = await storage.getSignerByToken(req.params.token);
    if (!signer) return res.status(404).json({ message: "Invalid link" });

    const { code } = req.body;
    if (!code) return res.status(400).json({ message: "Code is required" });

    if (!signer.otpCode || !signer.otpExpiresAt) {
      return res.status(400).json({ message: "No OTP requested. Please request a new code." });
    }

    if (new Date() > new Date(signer.otpExpiresAt)) {
      return res.status(400).json({ message: "Code has expired. Please request a new one." });
    }

    const OTP_MAX_ATTEMPTS = 5;
    if (!verifyOtp(String(code), signer.otpCode)) {
      const updated = await storage.atomicIncrementOtpAttempts(signer.id, OTP_MAX_ATTEMPTS);
      const newAttempts = updated?.otpAttempts ?? OTP_MAX_ATTEMPTS;
      if (newAttempts >= OTP_MAX_ATTEMPTS) {
        return res.status(429).json({
          message: "Too many incorrect attempts. Please request a new code.",
        });
      }
      return res.status(400).json({
        message: "Invalid code. Please try again.",
        attemptsRemaining: OTP_MAX_ATTEMPTS - newAttempts,
      });
    }

    await storage.updateSigner(signer.id, {
      otpVerified: true,
      otpCode: null,
      otpExpiresAt: null,
      otpAttempts: 0,
      otpVerifiedAt: new Date(),
      lastViewedAt: new Date(),
      signerIpAddress: req.ip || signer.signerIpAddress || null,
      signerUserAgent: req.get("user-agent") || signer.signerUserAgent || null,
    });

    const envelope = await storage.getEnvelope(signer.envelopeId);
    if (envelope && envelope.status === "sent") {
      await storage.updateEnvelope(signer.envelopeId, { status: "viewed" });
    }

    await storage.createAuditEvent({
      envelopeId: signer.envelopeId,
      eventType: "Identity verified via OTP",
      actorEmail: signer.email,
      ipAddress: req.ip || null,
      metadata: null,
    });

    res.json({ success: true });
  }));

  app.get("/api/sign/:token/document", asyncHandler(async (req, res) => {
    const signer = await storage.getSignerByToken(req.params.token);
    if (!signer) return res.status(404).json({ message: "Invalid link" });
    if (!signer.otpVerified) return res.status(403).json({ message: "Not verified" });

    const envelope = await storage.getEnvelope(signer.envelopeId);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });

    const signerAnnotations = await storage.getAnnotationsByEnvelopeAndSigner(envelope.id, signer.id);
    const fixedTextAnnotations = (await storage.getAnnotationsByEnvelope(envelope.id))
      .filter((annotation) => annotation.type === "text");
    const initialedPages = completedInitialPages(signerAnnotations, envelope.totalPages);

    const placedFields = Array.from(
      new Map([...signerAnnotations, ...fixedTextAnnotations].map((annotation) => [annotation.id, annotation])).values(),
    )
      .filter(a => a.placed)
      .map(a => ({
        id: a.id,
        type: a.type,
        pageNumber: a.pageNumber,
        xPos: a.xPos,
        yPos: a.yPos,
        width: a.width,
        height: a.height,
        value: a.type === "text" ? a.value : null,
      }));

    res.json({
      envelope: {
        id: envelope.id,
        subject: envelope.subject,
        externalRef: envelope.externalRef,
        originalPdfUrl: `/api/sign/${req.params.token}/original-pdf`,
        status: envelope.status,
        totalPages: envelope.totalPages,
        signaturePlacementMode: envelope.signaturePlacementMode,
        signedPdfUrl: envelope.signedPdfUrl ? `/api/sign/${req.params.token}/download` : null,
      },
      signer: {
        id: signer.id,
        fullName: signer.fullName,
        email: signer.email,
        signedAt: signer.signedAt,
        authenticationId: signer.signedAt
          ? generateAuthenticationId(signer.id, envelope.id, signer.signedAt)
          : null,
      },
      totalPages: envelope.totalPages,
      initialed: Array.from(new Set(initialedPages)),
      placedFields,
      signingFlow: signingFlow(signerAnnotations, envelope.totalPages),
      allSignersSigned: envelope.signers.length > 0 && envelope.signers.every(s => !!s.signedAt),
      signerProgress: {
        signed: envelope.signers.filter(s => !!s.signedAt).length,
        total: envelope.signers.length,
      },
    });
  }));

  app.get("/api/sign/:token/original-pdf", asyncHandler(async (req, res) => {
    const signer = await storage.getSignerByToken(req.params.token);
    if (!signer) return res.status(404).json({ message: "Invalid link" });
    if (!signer.otpVerified) return res.status(403).json({ message: "Not verified" });

    const envelope = await storage.getEnvelope(signer.envelopeId);
    if (!envelope || !envelope.originalPdfUrl) {
      return res.status(404).json({ message: "Document not found" });
    }

    const fileName = envelope.originalPdfUrl.replace(/^.*\//, "");
    if (!fileName || fileName.includes("..") || fileName.includes("/")) {
      return res.status(403).json({ message: "Access denied" });
    }

    res.setHeader("Content-Type", "application/pdf");
    const streamed = await streamFileToResponse(`/uploads/${fileName}`, res);
    if (!streamed && !res.headersSent) {
      return res.status(404).json({ message: "File not found" });
    }
  }));

  app.get("/api/sign/:token/review-pdf", asyncHandler(async (req, res) => {
    const signer = await storage.getSignerByToken(req.params.token);
    if (!signer) return res.status(404).json({ message: "Invalid link" });
    if (!signer.otpVerified) return res.status(403).json({ message: "Not verified" });

    const envelope = await storage.getEnvelope(signer.envelopeId);
    if (!envelope?.originalPdfUrl) return res.status(404).json({ message: "Document not found" });
    const downloaded = await downloadFile(envelope.originalPdfUrl);
    if (!downloaded) return res.status(404).json({ message: "Document not found" });

    const fixedTextAnnotations = (await storage.getAnnotationsByEnvelope(envelope.id))
      .filter((annotation) => annotation.placed && annotation.type === "text");
    let previewBytes = downloaded.data;
    if (fixedTextAnnotations.length > 0) {
      const stamped = await stampSignedPdf(
        downloaded.data,
        [{
          signer: { id: signer.id, fullName: signer.fullName, signedAt: null },
          annotations: fixedTextAnnotations,
        }],
        envelope.id,
        envelope.signaturePlacementMode ?? "fixed_bottom_centre",
      );
      previewBytes = Buffer.from(stamped.signedPdfBytes);
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Cache-Control", "private, no-store");
    res.send(previewBytes);
  }));
}

import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import { db, pool } from "./db";
import { buildReadinessHandler } from "./routes/readiness";
import { setupAuth, registerAuthRoutes, isAuthenticated } from "./replit_integrations/auth";
import { insertBackupSchema, createApiEnvelopeRequestSchema } from "@shared/schema";
import fs from "fs";
import { uploadFile, downloadFile, streamFileToResponse, fileExists, deleteFile } from "./fileStorage";
import { stampSignedPdf, renderCertificatePdf } from "./services/PdfService";
import { buildSigningLink } from "./services/SecurityService";
import { sendQueryNotification, sendCompletionNotifications, sendFirmSigningNotification, loadEmailSettings, getGmailProfile } from "./services/NotificationService";
import { asyncHandler } from "./middleware/asyncHandler";
import { validateId } from "./middleware/validators";
import { buildAdminGuard } from "./middleware/adminGuard";
import { buildV1EnvelopesRouter, buildSignedPdfFetchHandler, mintSignedPdfUrl } from "./routes/v1Envelopes";
import { buildV1ContactsRouter } from "./routes/v1Contacts";
import { buildContactsRouter } from "./routes/contacts";
import { registerSettingsRoutes } from "./routes/settings";
import { registerWishlistRoutes } from "./routes/wishlist";
import { registerEnvelopeDeletionRoutes } from "./routes/envelopeDeletion";
import { registerEnvelopeAdminRoutes } from "./routes/envelopeAdmin";
import { registerSignerAccessRoutes } from "./routes/signerAccess";
import { registerRollbackVersionRoutes } from "./routes/rollbackVersions";
import { registerBackupRoutes } from "./routes/backups";
import { emitEvent, uuidv7, type IdentityVerification } from "./services/EventDispatcher";
import { completedInitialPages, signingConsentError } from "./services/SigningFlowService";
import { buildCertificateContext } from "./services/CertificateContextService";

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // Non-public database readiness check (token-gated; /health stays DB-free).
  app.get("/ready", buildReadinessHandler({
    secret: () => process.env.SESSION_SECRET,
    ping: async () => { await pool.query("SELECT 1"); },
  }));

  await setupAuth(app);
  // NOTE: `registerAuthRoutes(app)` is intentionally deferred until *after*
  // the admin guard is mounted below, so /api/auth/user is also subject to
  // the domain + allowlist check. Without that ordering, a non-renosud user
  // with a valid OIDC session could still receive their profile JSON and
  // the frontend would render the admin shell.

  if (process.env.ARCHISIGN_TEST_SANDBOX === "1") {
    const { isTestSandbox } = await import("./testSandbox");
    console.warn(isTestSandbox()
      ? "[SANDBOX] ARCHISIGN_TEST_SANDBOX is enabled — files stay on local disk and emails are recorded, not sent. Test use only."
      : "[SANDBOX] ARCHISIGN_TEST_SANDBOX ignored outside development/test.");
  }

  // E2E auth bypass — gated by env var, refuses to engage in production.
  // When set, every request looks authenticated as a synthetic admin user so
  // Playwright can drive admin-only routes without an OIDC round-trip.
  if (
    process.env.E2E_AUTH_BYPASS === "1" &&
    (process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test")
  ) {
    console.warn(
      "[AUTH] E2E_AUTH_BYPASS is enabled — every request is treated as a synthetic admin user. Do not use in production.",
    );
    const { authStorage } = await import("./replit_integrations/auth/storage");
    let upserted = false;
    const E2E_USER_ID = "e2e-admin";
    const E2E_USER_EMAIL = "e2e@archisign.test";
    app.use(async (req, _res, next) => {
      if (!upserted) {
        try {
          await authStorage.upsertUser({
            id: E2E_USER_ID,
            email: E2E_USER_EMAIL,
            firstName: "E2E",
            lastName: "Admin",
            profileImageUrl: null,
          });
          upserted = true;
        } catch {
          // Best-effort; subsequent requests will retry.
        }
      }
      (req as any).user = {
        claims: {
          sub: E2E_USER_ID,
          email: E2E_USER_EMAIL,
          first_name: "E2E",
          last_name: "Admin",
        },
        access_token: "e2e",
        refresh_token: "e2e",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      };
      (req as any).isAuthenticated = () => true;
      next();
    });
  }

  // Archisign is a single-organisation app: only verified emails on the
  // configured domain (default renosud.com) may reach the admin API. The
  // optional ADMIN_EMAILS allowlist still applies as a further narrowing
  // filter on top of the domain rule. The guard is implemented in
  // ./middleware/adminGuard so it can be unit-tested in isolation.
  app.use(
    buildAdminGuard({
      isAuthenticated,
      createAuditEvent: (event) => storage.createAuditEvent(event),
    }),
  );

  // Mounted AFTER the admin guard so /api/auth/user is also subject to
  // the domain + allowlist check (see note above).
  registerAuthRoutes(app);

  registerEnvelopeAdminRoutes(app);

  registerSignerAccessRoutes(app);

  app.post("/api/sign/:token/initial", asyncHandler(async (req, res) => {
    const signer = await storage.getSignerByToken(req.params.token);
    if (!signer) return res.status(404).json({ message: "Invalid link" });
    if (!signer.otpVerified) return res.status(403).json({ message: "Not verified" });
    if (signer.signedAt) return res.status(400).json({ message: "Already signed" });

    const { pageNumber } = req.body;
    const envelope = await storage.getEnvelope(signer.envelopeId);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    if (!["sent", "viewed", "queried"].includes(envelope.status)) {
      return res.status(409).json({ message: "This document is not available for signing." });
    }
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > envelope.totalPages) {
      return res.status(400).json({ message: "Page number is required" });
    }

    await db.transaction(async (tx) => {
    const locked = await storage.getEnvelopeForUpdate(signer.envelopeId, tx);
    const currentSigner = (await storage.getSignersByEnvelope(signer.envelopeId, tx)).find(s => s.id === signer.id);
    if (!locked || !["sent", "viewed", "queried"].includes(locked.status) || !currentSigner || currentSigner.signedAt) {
      throw Object.assign(new Error("This document is no longer available for initials."), { status: 409 });
    }
    const allAnnotations = await storage.getAnnotationsByEnvelope(signer.envelopeId, tx);
    const signerFields = allAnnotations.filter(a => a.signerId === signer.id);
    const completed = completedInitialPages(signerFields, envelope.totalPages);
    if (Array.from({ length: pageNumber - 1 }, (_, i) => i + 1).some(p => !completed.includes(p))) {
      throw Object.assign(new Error("Please review the preceding pages first."), { status: 400 });
    }
    const placedInitials = allAnnotations.filter(
      a => a.placed && a.type === "initial" && a.pageNumber === pageNumber && a.signerId === signer.id
    );

    const initials = signer.fullName.split(" ").map(n => n[0]).join("").toUpperCase();

    if (placedInitials.length) {
      for (const field of placedInitials) await storage.updateAnnotation(field.id, { value: initials }, tx);
    } else {
      await storage.createAnnotation({
        envelopeId: signer.envelopeId,
        signerId: signer.id,
        pageNumber,
        xPos: 0.9,
        yPos: 0.95,
        type: "initial",
        value: initials,
        placed: true,
      }, tx);
    }

    await storage.createAuditEvent({
      envelopeId: signer.envelopeId,
      eventType: `Page ${pageNumber} initialed`,
      actorEmail: signer.email,
      ipAddress: req.ip || null,
      metadata: null,
    }, tx);
    });

    const existingAnnotations = await storage.getAnnotationsByEnvelopeAndSigner(signer.envelopeId, signer.id);
    const initialedPages = completedInitialPages(existingAnnotations, envelope.totalPages);

    res.json({ success: true, initialed: initialedPages });
  }));

  app.post("/api/sign/:token/query", asyncHandler(async (req, res) => {
    const signer = await storage.getSignerByToken(req.params.token);
    if (!signer) return res.status(404).json({ message: "Invalid link" });
    if (!signer.otpVerified) return res.status(403).json({ message: "Not verified" });

    const { message } = req.body;
    if (!message) return res.status(400).json({ message: "Message is required" });

    const envelope = await storage.getEnvelope(signer.envelopeId);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });

    await storage.createCommunicationLog({
      envelopeId: envelope.id,
      senderEmail: signer.email,
      messageBody: message,
      isExternalQuery: true,
      gmailMessageId: null,
    });

    await storage.updateEnvelope(envelope.id, { status: "queried" });

    const firmEmail = await getGmailProfile();
    const baseUrl = `${req.protocol}://${req.get("host")}`;
    const emailCfg = await loadEmailSettings();

    if (firmEmail) {
      try {
        await sendQueryNotification(signer, envelope, message, firmEmail, baseUrl, emailCfg);
      } catch (err) {
        console.error("Failed to forward query:", err);
      }
    }

    await storage.createAuditEvent({
      envelopeId: envelope.id,
      eventType: "Clarification requested",
      actorEmail: signer.email,
      ipAddress: req.ip || null,
      metadata: message,
    });

    if (envelope.webhookUrl) {
      try {
        await emitEvent({
          webhookUrl: envelope.webhookUrl,
          envelope: { id: envelope.id, externalRef: envelope.externalRef, origin: envelope.origin },
          eventData: {
            event: "envelope.queried",
            queryId: uuidv7(),
            signerEmail: signer.email,
            queryText: message,
            queriedAt: new Date().toISOString(),
          },
          tenantKey: envelope.origin || undefined,
        });
      } catch (err: any) {
        console.error(`[envelope.queried] emit failure for envelope ${envelope.id}: ${err?.message || err}`);
      }
    }

    res.json({ success: true });
  }));

  app.post("/api/sign/:token/sign", asyncHandler(async (req, res) => {
    const signer = await storage.getSignerByToken(req.params.token);
    if (!signer) return res.status(404).json({ message: "Invalid link" });
    if (!signer.otpVerified) return res.status(403).json({ message: "Not verified" });
    if (signer.signedAt) return res.status(400).json({ message: "Already signed" });

    const envelope = await storage.getEnvelope(signer.envelopeId);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });

    const existingAnnotations = await storage.getAnnotationsByEnvelopeAndSigner(envelope.id, signer.id);
    if (!["sent", "viewed", "queried"].includes(envelope.status)) {
      return res.status(409).json({ message: "This document is not available for signing." });
    }
    const consentError = signingConsentError(existingAnnotations, envelope.totalPages, req.body);
    if (consentError) return res.status(400).json({ message: consentError });

    const allEnvelopeAnnotations = await storage.getAnnotationsByEnvelope(envelope.id);
    // Multi-occurrence anchors (v1.5) can create several placed signature
    // boxes per signer — set the value on every one, not just the first.
    const placedSignatures = allEnvelopeAnnotations.filter(
      a => a.placed && a.type === "signature" && a.signerId === signer.id
    );
    const placedDateFields = allEnvelopeAnnotations.filter(
      a => a.placed && a.type === "date" && a.signerId === signer.id
    );

    const txResult = await db.transaction(async (tx) => {
      // Serialize review evidence with signing and concurrent recipient completion.
      const locked = await storage.getEnvelopeForUpdate(envelope.id, tx);
      if (!locked || !["sent", "viewed", "queried"].includes(locked.status)) {
        throw Object.assign(new Error("This document is no longer available for signing."), { status: 409 });
      }
      const claimed = await storage.atomicClaimSign(signer.id, tx);
      if (!claimed) {
        throw new Error("ALREADY_SIGNED");
      }
      const finalInitials = existingAnnotations.filter(a =>
        a.placed && a.type === "initial" && a.pageNumber === envelope.totalPages && !a.value?.trim());
      for (const field of finalInitials) {
        await storage.updateAnnotation(field.id, {
          value: signer.fullName.trim().split(/\s+/).map(n => n[0]).join("").toUpperCase(),
        }, tx);
      }
      await storage.createAuditEvent({
        envelopeId: envelope.id,
        eventType: "Final page acknowledged with signature",
        actorEmail: signer.email,
        ipAddress: req.ip || null,
        metadata: JSON.stringify({
          pageNumber: envelope.totalPages,
          combinedInitialFieldIds: finalInitials.map(f => f.id),
          explicitConsent: req.body?.acknowledgeFinalPage === true,
        }),
      }, tx);

      const signDateStr = new Date().toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      });

      for (const dateField of placedDateFields) {
        await storage.updateAnnotation(dateField.id, { value: signDateStr }, tx);
      }

      if (placedSignatures.length > 0) {
        for (const sig of placedSignatures) {
          await storage.updateAnnotation(sig.id, { value: signer.fullName }, tx);
        }
      } else {
        await storage.createAnnotation({
          envelopeId: envelope.id,
          signerId: signer.id,
          pageNumber: envelope.totalPages,
          xPos: 0.5,
          yPos: 0.9,
          type: "signature",
          value: signer.fullName,
          placed: true,
        }, tx);
      }

      const txSigners = await storage.getSignersByEnvelope(envelope.id, tx);
      const txAllSigned = txSigners.every(s => s.signedAt !== null);

      if (txAllSigned) {
        await storage.updateEnvelope(envelope.id, { status: "signed" }, tx);
      }

      await storage.createAuditEvent({
        envelopeId: envelope.id,
        eventType: "Document signed",
        actorEmail: signer.email,
        ipAddress: req.ip || null,
        metadata: null,
      }, tx);

      return { allSigned: txAllSigned, allSigners: txSigners };
    }).catch((err) => {
      if (err.message === "ALREADY_SIGNED") {
        return null as null;
      }
      throw err;
    });

    if (!txResult) {
      const currentSigner = await storage.getSignerByToken(req.params.token);
      if (currentSigner?.resendDeliveryClaimId) {
        return res.status(409).json({
          message: "A reminder is being delivered. Please try signing again in a moment.",
          code: "reminder_delivery_in_progress",
        });
      }
      return res.status(400).json({ message: "Already signed" });
    }

    const { allSigned, allSigners } = txResult;

    try {
      await sendFirmSigningNotification(
        envelope,
        allSigners,
        `${req.protocol}://${req.get("host")}`,
        await loadEmailSettings(),
        signer,
      );
    } catch (notificationError) {
      // The signature is already committed; a settings/email error must not
      // prevent PDF generation or the final completion notification.
      console.error(`Signature notification failed for envelope ${envelope.id}:`, notificationError);
    }

    if (allSigned && envelope.originalPdfUrl) {
      try {
        const downloaded = await downloadFile(envelope.originalPdfUrl);
        if (downloaded) {
          const signersWithAnnotations = await Promise.all(
            allSigners.map(async (s) => ({
              signer: { id: s.id, fullName: s.fullName, signedAt: s.signedAt },
              // Only stamp annotations the admin actually placed; unplaced
              // template rows (placed=false) must never leak onto the PDF.
              annotations: (await storage.getAnnotationsByEnvelopeAndSigner(envelope.id, s.id))
                .filter((a) => a.placed),
            }))
          );

          // Pull context via the shared builder so the standalone
          // /certificate.pdf download endpoint renders identical data.
          const certificateContext =
            (await buildCertificateContext(envelope.id)) ?? undefined;

          const { signedPdfBytes, documentHash } = await stampSignedPdf(
            Buffer.from(downloaded.data),
            signersWithAnnotations,
            envelope.id,
            envelope.signaturePlacementMode ?? "fixed_bottom_centre",
            certificateContext,
          );

          const signedFileName = `signed_${Date.now()}.pdf`;
          const signedPdfUrl = await uploadFile(signedFileName, Buffer.from(signedPdfBytes));
          await storage.updateEnvelope(envelope.id, { signedPdfUrl, documentHash });
        }
      } catch (pdfErr) {
        console.error("PDF signing failed:", pdfErr);
      }
    }

    if (allSigned) {
      const emailCfg = await loadEmailSettings();
      const baseUrl = `${req.protocol}://${req.get("host")}`;

      const updatedEnvelope = await storage.getEnvelope(envelope.id);
      await sendCompletionNotifications(
        { ...envelope, signedPdfUrl: updatedEnvelope?.signedPdfUrl || null },
        allSigners,
        baseUrl,
        emailCfg,
      );

      if (envelope.webhookUrl) {
        try {
          // Per §3.3 envelope.signed: identityVerification block built from the
          // most-recent signer (the one whose action triggered allSigned). For
          // multi-signer envelopes the contract documents this is the sealing
          // signer; for fields not yet captured (legacy rows) we emit the
          // documented sentinel so receivers can detect missing trail data.
          const SENTINEL = "unavailable_pre_capture";
          const sealingSigner = allSigners.find((s) => s.id === signer.id) ?? allSigners[allSigners.length - 1];
          const signedAt = sealingSigner.signedAt instanceof Date
            ? sealingSigner.signedAt.toISOString()
            : sealingSigner.signedAt
              ? new Date(sealingSigner.signedAt).toISOString()
              : new Date().toISOString();
          const toIso = (d: Date | string | null): string => {
            if (!d) return SENTINEL;
            const dt = d instanceof Date ? d : new Date(d);
            return Number.isNaN(dt.getTime()) ? SENTINEL : dt.toISOString();
          };

          const identityVerification: IdentityVerification = {
            method: "otp_email",
            otpIssuedAt: toIso(sealingSigner.otpIssuedAt),
            otpVerifiedAt: toIso(sealingSigner.otpVerifiedAt),
            signerIpAddress: sealingSigner.signerIpAddress || SENTINEL,
            signerUserAgent: sealingSigner.signerUserAgent || SENTINEL,
            lastViewedAt: toIso(sealingSigner.lastViewedAt),
            signedAt,
            authenticationId: `signer:${sealingSigner.id}:${signedAt}`,
          };

          const minted = mintSignedPdfUrl(envelope.id, baseUrl);

          await emitEvent({
            webhookUrl: envelope.webhookUrl,
            envelope: { id: envelope.id, externalRef: envelope.externalRef, origin: envelope.origin },
            eventData: {
              event: "envelope.signed",
              signedAt,
              signedPdfFetchUrl: minted.url,
              signedPdfFetchUrlExpiresAt: minted.expiresAt,
              identityVerification,
            },
            tenantKey: envelope.origin || undefined,
          });
        } catch (err: any) {
          console.error(`[envelope.signed] emit failure for envelope ${envelope.id}: ${err?.message || err}`);
        }
      }
    }

    res.json({ success: true, allSigned });
  }));

  // Admin "Download certificate" — re-renders the Certificate of Completion
  // through PdfService and returns only the certificate pages as a PDF, so
  // auditors / insurers can be sent just the certificate. Works for any
  // signed envelope, including legacy rows signed before the certificate
  // pipeline existed (those have no documentHash, so the integrity section
  // shows "—" rather than failing).
  app.get("/api/envelopes/:id/certificate.pdf", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const envelope = await storage.getEnvelope(id);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    // Certificate of *Completion* — only available once every signer has
    // signed. Partially-signed envelopes 409 so we never produce a
    // certificate that misrepresents an in-progress envelope as completed.
    const allSigned =
      (envelope.signers?.length ?? 0) > 0 &&
      envelope.signers.every((s) => !!s.signedAt);
    if (!allSigned) {
      return res.status(409).json({
        message: "Certificate is only available once all signers have signed",
      });
    }
    const ctx = await buildCertificateContext(id);
    if (!ctx) return res.status(404).json({ message: "Envelope not found" });
    const pdfBytes = await renderCertificatePdf(ctx, envelope.documentHash || null);
    const safeSubject = (envelope.subject || "envelope").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="certificate_${safeSubject}_${id}.pdf"`,
    );
    res.send(Buffer.from(pdfBytes));
  }));

  app.get("/api/sign/:token/download", asyncHandler(async (req, res) => {
    const signer = await storage.getSignerByToken(req.params.token);
    if (!signer) return res.status(404).json({ message: "Invalid link" });
    if (!signer.otpVerified) return res.status(403).json({ message: "Not verified" });
    if (!signer.signedAt) return res.status(400).json({ message: "Document not yet signed" });

    const envelope = await storage.getEnvelope(signer.envelopeId);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });

    const pdfUrl = envelope.signedPdfUrl || envelope.originalPdfUrl;
    if (!pdfUrl) return res.status(404).json({ message: "No PDF available" });

    const fileName = pdfUrl.replace(/^.*\//, "");
    if (!fileName || fileName.includes("..")) {
      return res.status(403).json({ message: "Access denied" });
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="signed_${envelope.subject.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf"`);
    const streamed = await streamFileToResponse(`/uploads/${fileName}`, res);
    if (!streamed && !res.headersSent) {
      return res.status(404).json({ message: "File not found" });
    }
  }));

  // /api/v1/* — Inter-App Contract v1.0 routes.
  // The signed-pdf-fetch endpoint is mounted before the API-key-protected
  // router because its URL signature is the auth.
  app.get("/api/v1/envelopes/:envelopeId/signed-pdf-fetch", buildSignedPdfFetchHandler());
  app.use("/api/v1", buildV1EnvelopesRouter());
  app.use("/api/v1", buildV1ContactsRouter());
  app.use("/api/contacts", buildContactsRouter());

  app.use("/uploads", asyncHandler(async (req, res) => {
    const fileName = req.path.replace(/^\/+/, "");
    if (!fileName || fileName.includes("..") || fileName.includes("/")) {
      return res.status(403).json({ message: "Access denied" });
    }
    const streamed = await streamFileToResponse(`/uploads/${fileName}`, res);
    if (!streamed) {
      return res.status(404).json({ message: "File not found" });
    }
  }));

  registerSettingsRoutes(app);

  registerWishlistRoutes(app);

  registerEnvelopeDeletionRoutes(app);

  registerRollbackVersionRoutes(app);

  registerBackupRoutes(app);

  return httpServer;
}

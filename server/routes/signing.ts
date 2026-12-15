import { signerAction } from "../middleware/envelopeActivity";
import type { Express } from "express";
import { storage } from "../storage";
import { db } from "../db";
import { uploadFile, downloadFile, streamFileToResponse } from "../fileStorage";
import { stampSignedPdf, renderCertificatePdf } from "../services/PdfService";
import { sendQueryNotification, sendCompletionNotifications, sendFirmSigningNotification, loadEmailSettings, getGmailProfile } from "../services/NotificationService";
import { asyncHandler } from "../middleware/asyncHandler";
import { validateId } from "../middleware/validators";
import { mintSignedPdfUrl } from "./v1Envelopes";
import { emitEvent, uuidv7, type IdentityVerification } from "../services/EventDispatcher";
import { completedInitialPages, signingConsentError } from "../services/SigningFlowService";
import { buildCertificateContext } from "../services/CertificateContextService";

/**
 * Signer-token routes, part 2: page initials, signer question, signing
 * (stamping, completion and webhooks), the admin certificate download, and
 * the signer's signed-PDF download. The certificate route keeps its admin
 * guard and ID validation from its original position between sign and
 * download. Moved word for word from server/routes.ts. Registered directly
 * on `app` at the same point in registerRoutes, so route order and
 * middleware are unchanged (check with scripts/route-table.ts).
 */
export function registerSigningRoutes(app: Express): void {
  app.post("/api/sign/:token/initial", signerAction(async (req, res) => {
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

  app.post("/api/sign/:token/query", signerAction(async (req, res) => {
    const signer = await storage.getSignerByToken(req.params.token);
    if (!signer) return res.status(404).json({ message: "Invalid link" });
    if (!signer.otpVerified) return res.status(403).json({ message: "Not verified" });

    const { message } = req.body;
    if (!message) return res.status(400).json({ message: "Message is required" });

    const envelope = await storage.getEnvelope(signer.envelopeId);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });

    if (!["sent", "viewed", "queried"].includes(envelope.status)) return res.status(409).json({ message: "This envelope is closed." });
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

  app.post("/api/sign/:token/sign", signerAction(async (req, res) => {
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
}

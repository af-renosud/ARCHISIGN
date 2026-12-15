import { envelopeAction } from "../middleware/envelopeActivity";
import type { Express } from "express";
import { storage } from "../storage";
import { db } from "../db";
import { createEnvelopeRequestSchema, createSignerRequestSchema, sendEnvelopeRequestSchema } from "@shared/schema";
import { z } from "zod";
import { upload } from "../middleware/pdfUpload";
import path from "path";
import fsPromises from "fs/promises";
import { uploadFile } from "../fileStorage";
import { getPageCount } from "../services/PdfService";
import { generateToken } from "../services/SecurityService";
import { sendReplyNotification, loadEmailSettings, getGmailProfile } from "../services/NotificationService";
import { InitialEnvelopeSendError, sendEnvelopeForSigning } from "../services/EnvelopeSendService";
import { asyncHandler } from "../middleware/asyncHandler";
import { validateId } from "../middleware/validators";
import { registerFieldPlacementRoutes } from "./fieldPlacements";
import { actorEmail } from "./actor";
import { mutateDraftPlacement } from "./draftPlacement";
import { buildResendHandler } from "./resend";
import { ContactService } from "../services/ContactService";
import { buildContinueHandler, buildLineageHandler } from "./continuation";
import { placementReviewBlock } from "../services/PlacementReviewService";

/**
 * Admin envelope routes: list, deleted list, read, edit placement mode, add
 * and remove draft signers, continuation and lineage, create (PDF upload),
 * send, resend and reply. Field placement routes are registered from here at
 * their original position so the route order is unchanged.
 * Moved word for word from server/routes.ts. Registered directly on `app`
 * at the same point in registerRoutes, after the admin guard, so route
 * order and protection are unchanged (check with scripts/route-table.ts).
 */
export function registerEnvelopeAdminRoutes(app: Express): void {
  app.get("/api/envelopes", asyncHandler(async (_req, res) => {
    const envs = await storage.getEnvelopes();
    res.json(envs);
  }));

  app.get("/api/envelopes/deleted", asyncHandler(async (_req, res) => {
    const deleted = await storage.getDeletedEnvelopes();
    res.json(deleted);
  }));

  app.get("/api/envelopes/:id", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const envelope = await storage.getEnvelope(id);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    res.json(envelope);
  }));

  const patchEnvelopeSchema = z.object({
    signaturePlacementMode: z.enum(["fixed_bottom_centre", "admin_placed"]).optional(),
  });

  app.patch("/api/envelopes/:id", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const parsed = patchEnvelopeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid update", errors: parsed.error.flatten().fieldErrors });
    }
    const existing = await storage.getEnvelope(id);
    if (!existing) return res.status(404).json({ message: "Envelope not found" });
    if (existing.status !== "draft") {
      return res.status(409).json({
        message: "Envelope can only be edited while in draft status",
      });
    }
    const updated = parsed.data.signaturePlacementMode !== undefined
      ? await mutateDraftPlacement(id, {
        code: "placement_mode_changed",
        message: "The signature placement mode was changed and must be reviewed again.",
      }, req.ip || null, (executor) => storage.updateEnvelope(id, parsed.data, executor))
      : await storage.updateEnvelope(id, parsed.data);
    res.json(updated);
  }));

  // Draft signer management. Signers can only be added or removed while the
  // envelope is a draft; once sent, continuation envelopes cover changes.
  // Each change runs inside mutateDraftPlacement so the envelope row is
  // locked, the draft state is re-checked, and ArchiDoc placement approval is
  // invalidated in the same transaction (see placement-review send fencing).
  const signerChangeReason = {
    code: "signers_changed",
    message: "The signer list was changed and the signature placement must be reviewed again.",
  };

  app.post("/api/envelopes/:id/signers", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const parsed = createSignerRequestSchema.safeParse({
      email: typeof req.body?.email === "string" ? req.body.email.trim() : req.body?.email,
      fullName: typeof req.body?.fullName === "string" ? req.body.fullName.trim() : req.body?.fullName,
    });
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid signer data", errors: parsed.error.flatten().fieldErrors });
    }
    const existing = await storage.getEnvelope(id);
    if (!existing) return res.status(404).json({ message: "Envelope not found" });
    if (existing.status !== "draft") {
      return res.status(409).json({ code: "envelope_not_draft", message: "Signers can only be changed while the envelope is a draft." });
    }
    const { email, fullName } = parsed.data;
    const signer = await mutateDraftPlacement(id, signerChangeReason, req.ip || null, async (executor) => {
      const current = await storage.getSignersByEnvelope(id, executor);
      if (current.some((s) => s.email.toLowerCase() === email.toLowerCase())) {
        throw Object.assign(new Error("This email is already a signer on this envelope."), {
          status: 409,
          code: "signer_duplicate_email",
        });
      }
      const created = await storage.createSigner({
        envelopeId: id,
        email,
        fullName,
        accessToken: generateToken(),
      }, executor);
      await storage.createAuditEvent({
        envelopeId: id,
        eventType: "Signer added",
        actorEmail: actorEmail(req),
        ipAddress: req.ip || null,
        metadata: JSON.stringify({ signerId: created.id, fullName, email }),
      }, executor);
      return created;
    });
    ContactService.bumpLastUsed([email]).catch(() => {});
    res.status(201).json(signer);
  }));

  app.delete("/api/envelopes/:id/signers/:signerId", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const signerId = Number(req.params.signerId);
    if (!Number.isInteger(signerId) || signerId <= 0) {
      return res.status(400).json({ message: "Invalid signer ID" });
    }
    const existing = await storage.getEnvelope(id);
    if (!existing) return res.status(404).json({ message: "Envelope not found" });
    if (existing.status !== "draft") {
      return res.status(409).json({ code: "envelope_not_draft", message: "Signers can only be changed while the envelope is a draft." });
    }
    const removedFields = await mutateDraftPlacement(id, signerChangeReason, req.ip || null, async (executor) => {
      const current = await storage.getSignersByEnvelope(id, executor);
      const target = current.find((s) => s.id === signerId);
      if (!target) {
        throw Object.assign(new Error("Signer not found"), { status: 404, code: "signer_not_found" });
      }
      if (current.length <= 1) {
        throw Object.assign(new Error("An envelope must keep at least one signer."), {
          status: 409,
          code: "last_signer",
        });
      }
      const fields = await storage.getAnnotationsByEnvelopeAndSigner(id, signerId, executor);
      await storage.deleteSigner(signerId, executor);
      await storage.createAuditEvent({
        envelopeId: id,
        eventType: "Signer removed",
        actorEmail: actorEmail(req),
        ipAddress: req.ip || null,
        metadata: JSON.stringify({
          signerId,
          fullName: target.fullName,
          email: target.email,
          removedFields: fields.length,
        }),
      }, executor);
      return fields.length;
    });
    res.json({ success: true, removedFields });
  }));

  // "Send for further signature" (continuation) routes — handlers live in
  // ./routes/continuation.ts, logic in services/ContinuationService.
  app.post("/api/envelopes/:id/continue", validateId, buildContinueHandler({
    bumpContactsLastUsed: (emails) => ContactService.bumpLastUsed(emails),
  }));
  app.get("/api/envelopes/:id/lineage", validateId, buildLineageHandler());

  app.post("/api/envelopes", upload.single("pdf"), asyncHandler(async (req, res) => {
    // A PDF is mandatory: there is no post-creation attach mechanism, so a
    // PDF-less envelope can never be signed (mirrors the v1 API's
    // require-a-PDF-source refinement). Checked first — before any DB work.
    if (!req.file) {
      return res.status(400).json({ message: "A PDF document is required", errors: { pdf: ["A PDF document is required"] } });
    }

    const envelopeParsed = createEnvelopeRequestSchema.safeParse(req.body);
    if (!envelopeParsed.success) {
      return res.status(400).json({ message: "Invalid envelope data", errors: envelopeParsed.error.flatten().fieldErrors });
    }
    const { subject, externalRef, webhookUrl, message, signaturePlacementMode } = envelopeParsed.data;

    let resolvedPlacementMode: "fixed_bottom_centre" | "admin_placed" = signaturePlacementMode ?? "fixed_bottom_centre";
    if (!signaturePlacementMode) {
      const defaultPlacement = await storage.getSetting("default_signature_placement_mode");
      if (defaultPlacement?.value === "admin_placed" || defaultPlacement?.value === "fixed_bottom_centre") {
        resolvedPlacementMode = defaultPlacement.value;
      }
    }

    let rawSigners: unknown[];
    try {
      rawSigners = JSON.parse(req.body.signers || "[]");
    } catch {
      return res.status(400).json({ message: "Invalid signers JSON" });
    }

    if (!Array.isArray(rawSigners) || rawSigners.length === 0) {
      return res.status(400).json({ message: "At least one signer is required" });
    }

    const signersParsed = z.array(createSignerRequestSchema).safeParse(rawSigners);
    if (!signersParsed.success) {
      return res.status(400).json({ message: "Invalid signer data", errors: signersParsed.error.flatten().fieldErrors });
    }
    const signersData = signersParsed.data;

    let pdfUrl: string | undefined;
    let totalPages = 1;
    if (req.file) {
      try {
        const ext = path.extname(req.file.originalname);
        const newName = `${req.file.filename}${ext}`;
        const pdfBytes = await fsPromises.readFile(req.file.path);
        pdfUrl = await uploadFile(newName, pdfBytes);

        try {
          totalPages = await getPageCount(pdfBytes);
        } catch {
          totalPages = 1;
        }
      } finally {
        await fsPromises.unlink(req.file.path).catch(() => {});
      }
    }

    const envelope = await db.transaction(async (tx) => {
      const env = await storage.createEnvelope({
        subject,
        externalRef: externalRef || null,
        message: message || null,
        webhookUrl: webhookUrl || null,
        originalPdfUrl: pdfUrl || null,
        signedPdfUrl: null,
        totalPages,
        status: "draft",
        gmailThreadId: null,
        signaturePlacementMode: resolvedPlacementMode,
      }, tx);

      for (const s of signersData) {
        await storage.createSigner({
          envelopeId: env.id,
          email: s.email,
          fullName: s.fullName,
          accessToken: generateToken(),
        }, tx);
      }

      await storage.createAuditEvent({
        envelopeId: env.id,
        eventType: "Envelope created",
        actorEmail: null,
        ipAddress: req.ip || null,
        metadata: null,
      }, tx);

      return env;
    });

    ContactService.bumpLastUsed(signersData.map(s => s.email)).catch(() => {});

    const full = await storage.getEnvelope(envelope.id);
    res.json(full);
  }));

  registerFieldPlacementRoutes(app);

  app.post("/api/envelopes/:id/send", envelopeAction(async (req, res) => {
    const sendParsed = sendEnvelopeRequestSchema.safeParse(req.body ?? {});
    if (!sendParsed.success) {
      return res.status(400).json({
        message: "Invalid send data",
        errors: sendParsed.error.flatten().fieldErrors,
      });
    }

    try {
      const updated = await sendEnvelopeForSigning({
        envelopeId: parseInt(req.params.id),
        request: sendParsed.data,
        baseUrl: `${req.protocol}://${req.get("host")}`,
        ipAddress: req.ip || null,
      });
      res.json(updated);
    } catch (err) {
      if (err instanceof InitialEnvelopeSendError) {
        return res.status(err.status).json(err.toResponseBody());
      }
      throw err;
    }
  }));

  app.post("/api/envelopes/:id/resend", buildResendHandler());

  app.post("/api/envelopes/:id/reply", envelopeAction(async (req, res) => {
    const id = parseInt(req.params.id);
    const { message } = req.body;
    if (!message) return res.status(400).json({ message: "Message is required" });

    const envelope = await storage.getEnvelope(id);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    // Legacy PDF-less rows must not re-enter the signing flow via reply either.
    if (!envelope.originalPdfUrl) {
      return res.status(409).json({ code: "pdf_missing", message: "Envelope has no PDF document and cannot be sent" });
    }
    if (envelope.status === "draft") {
      const placementBlock = placementReviewBlock(envelope);
      return res.status(409).json(placementBlock
        ? { ...placementBlock, error: placementBlock.code }
        : {
            code: "initial_send_required",
            message: "Draft envelopes must be sent through the signing invitation flow before replies can be sent.",
          });
    }

    if (!["sent", "viewed", "queried"].includes(envelope.status)) return res.status(409).json({ message: "This envelope is closed." });
    const firmEmail = await getGmailProfile();

    const baseUrl = `${req.protocol}://${req.get("host")}`;
    const emailCfg = await loadEmailSettings();
    for (const signer of envelope.signers) {
      try {
        await sendReplyNotification(signer, envelope, message, baseUrl, emailCfg);
      } catch (err) {
        // Provider errors can contain recipient addresses; log only the internal ID.
        console.error(`Failed to send reply for signer ${signer.id}`);
      }
    }

    await storage.createCommunicationLog({
      envelopeId: id,
      senderEmail: firmEmail || "architect@firm.com",
      messageBody: message,
      isExternalQuery: false,
      gmailMessageId: null,
    });

    await storage.updateEnvelope(id, { status: "sent" });
    await storage.createAuditEvent({
      envelopeId: id,
      eventType: "Reply sent to signer query",
      actorEmail: firmEmail || null,
      ipAddress: req.ip || null,
      metadata: null,
    });

    const updated = await storage.getEnvelope(id);
    res.json(updated);
  }));
}

import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage, type DbExecutor } from "./storage";
import { db, pool } from "./db";
import { buildReadinessHandler } from "./routes/readiness";
import { setupAuth, registerAuthRoutes, isAuthenticated } from "./replit_integrations/auth";
import { insertRollbackVersionSchema, insertBackupSchema, createEnvelopeRequestSchema, createSignerRequestSchema, createApiEnvelopeRequestSchema, sendEnvelopeRequestSchema, wishlistCreateRequestSchema, wishlistUpdateRequestSchema } from "@shared/schema";
import { z } from "zod";
import { upload } from "./middleware/pdfUpload";
import path from "path";
import fs from "fs";
import fsPromises from "fs/promises";
import { uploadFile, downloadFile, streamFileToResponse, fileExists, deleteFile, uploadBackup, downloadBackup, deleteBackupFile } from "./fileStorage";
import { getPageCount, stampSignedPdf, renderCertificatePdf, type EnvelopeCertificateContext } from "./services/PdfService";
import { generateToken, generateOtp, hashOtp, verifyOtp, buildSigningLink, generateAuthenticationId } from "./services/SecurityService";
import { sendReplyNotification, sendOtpEmail, sendQueryNotification, sendCompletionNotifications, sendFirmSigningNotification, loadEmailSettings, getGmailProfile } from "./services/NotificationService";
import { InitialEnvelopeSendError, sendEnvelopeForSigning } from "./services/EnvelopeSendService";
import { asyncHandler } from "./middleware/asyncHandler";
import { validateId } from "./middleware/validators";
import { buildAdminGuard } from "./middleware/adminGuard";
import { buildV1EnvelopesRouter, buildSignedPdfFetchHandler, mintSignedPdfUrl } from "./routes/v1Envelopes";
import { buildV1ContactsRouter } from "./routes/v1Contacts";
import { buildContactsRouter } from "./routes/contacts";
import { buildResendHandler } from "./routes/resend";
import { ContactService } from "./services/ContactService";
import { autoPlaceFooterInitials } from "./services/InitialPlacementService";
import { buildContinueHandler, buildLineageHandler } from "./routes/continuation";
import { emitEvent, uuidv7, type IdentityVerification } from "./services/EventDispatcher";
import { completedInitialPages, signingFlow, signingConsentError } from "./services/SigningFlowService";
import {
  ARCHIDOC_ORIGIN,
  invalidatedPlacementPatch,
  placementReviewBlock,
} from "./services/PlacementReviewService";

// Shared certificate-context builder used by both the completion-stamping
// path (where the cert is appended to the signed PDF) and the standalone
// /certificate.pdf admin download. Kept in the route layer per the
// architecture rule that PdfService stays a pure renderer with no storage
// or settings dependencies.
async function buildCertificateContext(envelopeId: number): Promise<EnvelopeCertificateContext | null> {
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

function actorEmail(req: any): string | null {
  return req.user?.claims?.email || null;
}

async function invalidatePlacementReview(
  envelope: NonNullable<Awaited<ReturnType<typeof storage.getEnvelopeForUpdate>>>,
  reason: { code: string; message: string },
  ipAddress: string | null,
  executor: DbExecutor = db,
): Promise<void> {
  const patch = invalidatedPlacementPatch(envelope, reason);
  if (!patch) return;
  const wasSendable = envelope.placementReviewState === "ready" || envelope.placementReviewState === "approved";
  await storage.updateEnvelope(envelope.id, patch, executor);
  if (wasSendable) {
    await storage.createAuditEvent({
      envelopeId: envelope.id,
      eventType: "Signature placement approval invalidated",
      actorEmail: null,
      ipAddress,
      metadata: JSON.stringify(reason),
    }, executor);
  }
}

async function mutateDraftPlacement<T>(
  envelopeId: number,
  reason: { code: string; message: string },
  ipAddress: string | null,
  mutation: (executor: DbExecutor, lockedEnvelope: NonNullable<Awaited<ReturnType<typeof storage.getEnvelopeForUpdate>>>) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const lockedEnvelope = await storage.getEnvelopeForUpdate(envelopeId, tx);
    if (!lockedEnvelope) {
      throw Object.assign(new Error("Envelope not found"), { status: 404, code: "envelope_not_found" });
    }
    if (lockedEnvelope.status !== "draft") {
      throw Object.assign(new Error("Envelope can only be edited while in draft status"), {
        status: 409,
        code: "envelope_not_draft",
      });
    }
    const result = await mutation(tx, lockedEnvelope);
    await invalidatePlacementReview(lockedEnvelope, reason, ipAddress, tx);
    return result;
  });
}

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

  app.get("/api/envelopes/:id/annotations", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const envelope = await storage.getEnvelope(id);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    const allAnnotations = await storage.getAnnotationsByEnvelope(id);
    res.json(allAnnotations);
  }));

  const fixedTextValueSchema = z.string()
    .trim()
    .min(1, "Fixed text is required")
    .max(500, "Fixed text cannot exceed 500 characters")
    .refine((value) => !/[\r\n]/.test(value), "Fixed text must be a single line");
  const annotationCreateSchema = z.object({
    signerId: z.number().int().positive(),
    pageNumber: z.number().int().positive(),
    xPos: z.number().min(0).max(1),
    yPos: z.number().min(0).max(1),
    width: z.number().min(0.01).max(1).optional(),
    height: z.number().min(0.01).max(1).optional(),
    type: z.enum(["initial", "signature", "date", "text"]),
    value: fixedTextValueSchema.optional(),
  }).superRefine((data, ctx) => {
    if (data.type === "text" && data.value === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "Fixed text is required" });
    }
    if (data.type !== "text" && data.value !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "Only fixed text fields may have a setup value" });
    }
  });
  const annotationUpdateSchema = z.object({
    xPos: z.number().min(0).max(1).optional(),
    yPos: z.number().min(0).max(1).optional(),
    width: z.number().min(0.01).max(1).optional().nullable(),
    height: z.number().min(0.01).max(1).optional().nullable(),
    pageNumber: z.number().int().positive().optional(),
    value: fixedTextValueSchema.optional(),
  });
  const annotationDefaultDimensions = {
    initial: { width: 0.08, height: 0.04 },
    signature: { width: 0.25, height: 0.08 },
    date: { width: 0.15, height: 0.03 },
    text: { width: 0.3, height: 0.04 },
  } as const;
  const annotationFitsPage = (
    type: keyof typeof annotationDefaultDimensions,
    xPos: number,
    yPos: number,
    width: number | null | undefined,
    height: number | null | undefined,
  ) => {
    const defaults = annotationDefaultDimensions[type];
    return xPos + (width ?? defaults.width) <= 1 && yPos + (height ?? defaults.height) <= 1;
  };

  app.post("/api/envelopes/:id/annotations", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const envelope = await storage.getEnvelope(id);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    if (envelope.status !== "draft") return res.status(400).json({ message: "Can only place fields on draft envelopes" });
    const parsed = annotationCreateSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid annotation data", errors: parsed.error.flatten().fieldErrors });
    const { signerId, pageNumber, xPos, yPos, width, height, type, value } = parsed.data;
    if (!envelope.signers.some(s => s.id === signerId)) return res.status(400).json({ message: "Signer does not belong to this envelope" });
    if (pageNumber > envelope.totalPages) return res.status(400).json({ message: "Page number exceeds document pages" });
    if (!annotationFitsPage(type, xPos, yPos, width, height)) {
      return res.status(400).json({ message: "Annotation must fit entirely within the document page" });
    }
    const annotation = await mutateDraftPlacement(id, {
      code: "field_layout_changed",
      message: "A field was added or repositioned and the placement must be approved.",
    }, req.ip || null, (executor) => storage.createAnnotation({
        envelopeId: id, signerId, pageNumber, xPos, yPos,
        width: width ?? null, height: height ?? null, type,
        value: type === "text" ? value! : null,
        placed: true,
      }, executor));
    res.json(annotation);
  }));

  app.post("/api/envelopes/:id/annotations/auto-initials", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const envelope = await storage.getEnvelope(id);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    if (envelope.status !== "draft") return res.status(400).json({ message: "Can only place fields on draft envelopes" });
    const { created, skipped } = await db.transaction(async (tx) => {
      const lockedEnvelope = await storage.getEnvelopeForUpdate(id, tx);
      if (!lockedEnvelope) throw Object.assign(new Error("Envelope not found"), { status: 404 });
      if (lockedEnvelope.status !== "draft") {
        throw Object.assign(new Error("Can only place fields on draft envelopes"), { status: 409 });
      }
      const result = await (async (executor: DbExecutor) => {
        const result = await autoPlaceFooterInitials({ ...envelope, ...lockedEnvelope }, executor);
        if (result.created.length > 0) {
          await invalidatePlacementReview(lockedEnvelope, {
            code: "field_layout_changed",
            message: "Automatic initial fields changed the field layout and it must be approved.",
          }, req.ip || null, executor);
        }
        await storage.createAuditEvent({
          envelopeId: id,
          eventType: "Footer initials auto-placed",
          actorEmail: null,
          ipAddress: req.ip || null,
          metadata: JSON.stringify({ created: result.created.length, skipped: result.skipped }),
        }, executor);
        return result;
      })(tx);
      return result;
    });
    res.json({ created, skipped });
  }));

  app.put("/api/envelopes/:id/annotations/:annotationId", validateId, asyncHandler(async (req, res) => {
    const envelopeId = (req as any).validatedId;
    const annotationId = parseInt(req.params.annotationId);
    if (isNaN(annotationId)) return res.status(400).json({ message: "Invalid annotation ID" });
    const envelope = await storage.getEnvelope(envelopeId);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    if (envelope.status !== "draft") return res.status(400).json({ message: "Can only edit fields on draft envelopes" });
    const parsed = annotationUpdateSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid update data", errors: parsed.error.flatten().fieldErrors });
    const existing = (await storage.getAnnotationsByEnvelope(envelopeId))
      .find((annotation) => annotation.id === annotationId);
    if (!existing) return res.status(404).json({ message: "Annotation not found" });
    if (parsed.data.value !== undefined && existing.type !== "text") {
      return res.status(400).json({ message: "Only fixed text fields may have a setup value" });
    }
    const nextPageNumber = parsed.data.pageNumber ?? existing.pageNumber;
    if (nextPageNumber > envelope.totalPages) {
      return res.status(400).json({ message: "Page number exceeds document pages" });
    }
    if (!annotationFitsPage(
      existing.type,
      parsed.data.xPos ?? existing.xPos,
      parsed.data.yPos ?? existing.yPos,
      parsed.data.width === undefined ? existing.width : parsed.data.width,
      parsed.data.height === undefined ? existing.height : parsed.data.height,
    )) {
      return res.status(400).json({ message: "Annotation must fit entirely within the document page" });
    }
    const updated = await mutateDraftPlacement(envelopeId, {
      code: "field_layout_changed",
      message: "A field was added or repositioned and the placement must be approved.",
    }, req.ip || null, async (executor) => {
      const current = (await storage.getAnnotationsByEnvelope(envelopeId, executor))
        .find((annotation) => annotation.id === annotationId);
      if (!current) {
        throw Object.assign(new Error("Annotation not found"), { status: 404, code: "annotation_not_found" });
      }
      return storage.updateAnnotation(annotationId, parsed.data, executor);
    });
    res.json(updated);
  }));

  app.delete("/api/envelopes/:id/annotations/:annotationId", validateId, asyncHandler(async (req, res) => {
    const envelopeId = (req as any).validatedId;
    const annotationId = parseInt(req.params.annotationId);
    if (isNaN(annotationId)) return res.status(400).json({ message: "Invalid annotation ID" });
    const envelope = await storage.getEnvelope(envelopeId);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    if (envelope.status !== "draft") return res.status(400).json({ message: "Can only remove fields on draft envelopes" });
    const existing = (await storage.getAnnotationsByEnvelope(envelopeId))
      .find((annotation) => annotation.id === annotationId);
    if (!existing) return res.status(404).json({ message: "Annotation not found" });
    await mutateDraftPlacement(envelopeId, {
      code: "field_layout_changed",
      message: "A field was removed and the placement must be approved.",
    }, req.ip || null, async (executor) => {
      const current = (await storage.getAnnotationsByEnvelope(envelopeId, executor))
        .find((annotation) => annotation.id === annotationId);
      if (!current) {
        throw Object.assign(new Error("Annotation not found"), { status: 404, code: "annotation_not_found" });
      }
      await storage.deleteAnnotation(annotationId, executor);
    });
    res.json({ success: true });
  }));

  app.post("/api/envelopes/:id/placement-review/approve", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const envelope = await storage.getEnvelope(id);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    if (envelope.origin !== ARCHIDOC_ORIGIN) {
      return res.status(400).json({ code: "placement_review_not_required", message: "Placement review applies only to Archie Doc envelopes." });
    }
    if (envelope.status !== "draft") {
      return res.status(409).json({ code: "envelope_not_draft", message: "Only a draft envelope can have its placement approved." });
    }
    const approvedAt = new Date();
    const reviewer = actorEmail(req);
    const updated = await db.transaction(async (tx) => {
      const lockedEnvelope = await storage.getEnvelopeForUpdate(id, tx);
      if (!lockedEnvelope) throw Object.assign(new Error("Envelope not found"), { status: 404 });
      if (lockedEnvelope.status !== "draft") {
        throw Object.assign(new Error("Only a draft envelope can have its placement approved."), { status: 409 });
      }
      const [annotations, signers] = await Promise.all([
        storage.getAnnotationsByEnvelope(id, tx),
        storage.getSignersByEnvelope(id, tx),
      ]);
      const missingSigners = signers.filter((signer) =>
        !annotations.some((annotation) =>
          annotation.signerId === signer.id &&
          annotation.type === "signature" &&
          annotation.placed));
      if (missingSigners.length > 0) {
        throw Object.assign(
          new Error("Every signer must have at least one placed signature field before approval."),
          { status: 409, code: "placement_incomplete", missingSignerIds: missingSigners.map((signer) => signer.id) },
        );
      }
      const approved = await storage.updateEnvelope(id, {
        placementReviewState: "approved",
        placementApprovedRevision: lockedEnvelope.placementRevision,
        placementApprovedBy: reviewer,
        placementApprovedAt: approvedAt,
      }, tx);
      await storage.createAuditEvent({
        envelopeId: id,
        eventType: "Signature placement approved",
        actorEmail: reviewer,
        ipAddress: req.ip || null,
        metadata: JSON.stringify({
          revision: lockedEnvelope.placementRevision,
          priorConfidence: lockedEnvelope.placementConfidence,
        }),
      }, tx);
      return approved;
    });
    res.json(updated);
  }));

  app.post("/api/envelopes/:id/placement-review/request", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const envelope = await storage.getEnvelope(id);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    if (envelope.origin !== ARCHIDOC_ORIGIN) {
      return res.status(400).json({ code: "placement_review_not_required", message: "Placement review applies only to Archie Doc envelopes." });
    }
    if (envelope.status !== "draft") {
      return res.status(409).json({ code: "envelope_not_draft", message: "Only a draft envelope can be returned to placement review." });
    }
    await mutateDraftPlacement(id, {
      code: "manual_review_requested",
      message: "An administrator requested a fresh review of the signature placement.",
    }, req.ip || null, async () => undefined);
    const updated = await storage.getEnvelope(id);
    res.json(updated);
  }));

  app.post("/api/envelopes/:id/send", asyncHandler(async (req, res) => {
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

  app.post("/api/envelopes/:id/reply", asyncHandler(async (req, res) => {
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

  app.post("/api/sign/:token/request-otp", asyncHandler(async (req, res) => {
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
      await sendOtpEmail(signer, envelope?.subject || "", otp, baseUrl, emailCfg);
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

  app.post("/api/sign/:token/verify-otp", asyncHandler(async (req, res) => {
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

  app.get("/api/settings", asyncHandler(async (_req, res) => {
    res.json(await storage.getAllSettings());
  }));
  app.get("/api/settings/:key", asyncHandler(async (req, res) => {
    const setting = await storage.getSetting(req.params.key);
    if (!setting) return res.status(404).json({ error: "Setting not found" });
    res.json(setting);
  }));
  app.put("/api/settings", asyncHandler(async (req, res) => {
    if (!Array.isArray(req.body)) return res.status(400).json({ error: "Expected array of settings" });
    const results = [];
    for (const s of req.body) {
      if (!s.key || !s.value || !s.label) continue;
      results.push(await storage.upsertSetting(s));
    }
    res.json(results);
  }));

  app.get("/api/wishlist", asyncHandler(async (_req, res) => {
    res.json(await storage.getWishlistItems());
  }));
  app.post("/api/wishlist", asyncHandler(async (req, res) => {
    const parsed = wishlistCreateRequestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.flatten() });
    const created = await storage.createWishlistItem({
      title: parsed.data.title,
      description: parsed.data.description ?? null,
      kind: parsed.data.kind,
      createdBy: (req.user as any)?.email ?? null,
    });
    res.status(201).json(created);
  }));
  app.patch("/api/wishlist/:id", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const parsed = wishlistUpdateRequestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.flatten() });
    const updated = await storage.updateWishlistItem(id, parsed.data as any);
    if (!updated) return res.status(404).json({ message: "Wishlist item not found" });
    res.json(updated);
  }));
  app.delete("/api/wishlist/:id", validateId, asyncHandler(async (req, res) => {
    await storage.deleteWishlistItem((req as any).validatedId);
    res.json({ success: true });
  }));

  app.post("/api/envelopes/:id/soft-delete", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const { reason } = req.body || {};
    if (!reason || typeof reason !== "string" || reason.trim().length === 0) {
      return res.status(400).json({ message: "A reason for deletion is required" });
    }
    const envelope = await storage.softDeleteEnvelope(id);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    await storage.createAuditEvent({
      envelopeId: id, eventType: "Envelope deleted",
      actorEmail: (req.user as any)?.email || null,
      ipAddress: req.ip || null,
      metadata: JSON.stringify({ reason: reason.trim() }),
    });
    res.json(envelope);
  }));
  app.post("/api/envelopes/:id/restore", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const envelope = await storage.restoreEnvelope(id);
    if (!envelope) return res.status(404).json({ message: "Envelope not found" });
    res.json(envelope);
  }));

  app.get("/api/rollback-versions", asyncHandler(async (_req, res) => {
    res.json(await storage.getRollbackVersions());
  }));
  app.post("/api/rollback-versions", asyncHandler(async (req, res) => {
    const parsed = insertRollbackVersionSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.flatten() });
    res.json(await storage.createRollbackVersion(parsed.data));
  }));
  app.patch("/api/rollback-versions/:id", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const allowedFields: Record<string, unknown> = {};
    if (req.body.versionLabel !== undefined) allowedFields.versionLabel = req.body.versionLabel;
    if (req.body.note !== undefined) allowedFields.note = req.body.note;
    if (req.body.status !== undefined) {
      if (!["active", "superseded"].includes(req.body.status)) return res.status(400).json({ message: "Invalid status" });
      allowedFields.status = req.body.status;
    }
    const updated = await storage.updateRollbackVersion(id, allowedFields);
    if (!updated) return res.status(404).json({ message: "Version not found" });
    res.json(updated);
  }));
  app.delete("/api/rollback-versions/:id", validateId, asyncHandler(async (req, res) => {
    await storage.deleteRollbackVersion((req as any).validatedId);
    res.json({ success: true });
  }));

  app.get("/api/backups", asyncHandler(async (_req, res) => {
    res.json(await storage.getBackups());
  }));
  app.post("/api/backups", asyncHandler(async (_req, res) => {
    const backupData = {
      exportedAt: new Date().toISOString(),
      envelopes: await storage.getEnvelopes(),
      settings: await storage.getAllSettings(),
      rollbackVersions: await storage.getRollbackVersions(),
    };
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `archisign-backup-manual-${timestamp}.json`;
    await uploadBackup(filename, JSON.stringify(backupData, null, 2));
    res.json(await storage.createBackup({ filename }));
  }));
  app.get("/api/backups/:id/download", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const backup = (await storage.getBackups()).find(b => b.id === id);
    if (!backup) return res.status(404).json({ message: "Backup not found" });
    const backupData = await downloadBackup(backup.filename);
    if (!backupData) return res.status(404).json({ message: "Backup file not found" });
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", `attachment; filename="${backup.filename}"`);
    res.send(backupData);
  }));
  app.delete("/api/backups/:id", validateId, asyncHandler(async (req, res) => {
    const id = (req as any).validatedId;
    const backup = (await storage.getBackups()).find(b => b.id === id);
    if (backup) await deleteBackupFile(backup.filename);
    await storage.deleteBackup(id);
    res.json({ success: true });
  }));

  return httpServer;
}

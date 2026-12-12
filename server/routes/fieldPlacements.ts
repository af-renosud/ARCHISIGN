import type { Express } from "express";
import { z } from "zod";
import { storage, type DbExecutor } from "../storage";
import { db } from "../db";
import { asyncHandler } from "../middleware/asyncHandler";
import { validateId } from "../middleware/validators";
import { autoPlaceFooterInitials } from "../services/InitialPlacementService";
import { ARCHIDOC_ORIGIN } from "../services/PlacementReviewService";
import { actorEmail } from "./actor";
import { invalidatePlacementReview, mutateDraftPlacement } from "./draftPlacement";

/**
 * Admin field placement (list, add, auto-place footer initials, move, remove)
 * and ArchiDoc placement review (approve, request a fresh review).
 * Moved word for word from server/routes.ts. Registered directly on `app`
 * at the same point in registerRoutes, after the admin guard, so route
 * order and protection are unchanged (check with scripts/route-table.ts).
 */
export function registerFieldPlacementRoutes(app: Express): void {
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
}

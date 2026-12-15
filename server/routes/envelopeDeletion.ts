import { buildCancelHandler } from "./cancelEnvelope";
import type { Express } from "express";
import { storage } from "../storage";
import { asyncHandler } from "../middleware/asyncHandler";
import { validateId } from "../middleware/validators";

/**
 * Admin envelope soft-delete (with required reason, audited) and restore.
 * Moved word for word from server/routes.ts. Registered directly on `app`
 * at the same point in registerRoutes, after the admin guard, so route
 * order and protection are unchanged (check with scripts/route-table.ts).
 */
export function registerEnvelopeDeletionRoutes(app: Express): void {
  app.post("/api/envelopes/:id/cancel", validateId, buildCancelHandler());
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
      // The signed-in admin's email lives in the session's OIDC claims.
      actorEmail: (req.user as { claims?: { email?: string } } | undefined)?.claims?.email || null,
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
}

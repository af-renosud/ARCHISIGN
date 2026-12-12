import type { Express } from "express";
import { storage } from "../storage";
import { insertRollbackVersionSchema } from "@shared/schema";
import { asyncHandler } from "../middleware/asyncHandler";
import { validateId } from "../middleware/validators";

/**
 * Admin rollback-version register: list, create, update, delete.
 * Moved word for word from server/routes.ts. Registered directly on `app`
 * at the same point in registerRoutes, after the admin guard, so route
 * order and protection are unchanged (check with scripts/route-table.ts).
 */
export function registerRollbackVersionRoutes(app: Express): void {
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
}

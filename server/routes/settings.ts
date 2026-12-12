import type { Express } from "express";
import { storage } from "../storage";
import { asyncHandler } from "../middleware/asyncHandler";

/**
 * Admin settings: list, read one, bulk upsert.
 * Moved word for word from server/routes.ts. Registered directly on `app`
 * at the same point in registerRoutes, after the admin guard, so route
 * order and protection are unchanged (check with scripts/route-table.ts).
 */
export function registerSettingsRoutes(app: Express): void {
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
}

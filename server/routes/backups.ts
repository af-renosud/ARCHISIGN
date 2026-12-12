import type { Express } from "express";
import { storage } from "../storage";
import { downloadBackup, deleteBackupFile } from "../fileStorage";
import { createJsonBackup } from "../services/BackupService";
import { asyncHandler } from "../middleware/asyncHandler";
import { validateId } from "../middleware/validators";

/**
 * Admin JSON backups: list, create, download, delete.
 * Moved word for word from server/routes.ts. Registered directly on `app`
 * at the same point in registerRoutes, after the admin guard, so route
 * order and protection are unchanged (check with scripts/route-table.ts).
 */
export function registerBackupRoutes(app: Express): void {
  app.get("/api/backups", asyncHandler(async (_req, res) => {
    res.json(await storage.getBackups());
  }));
  app.post("/api/backups", asyncHandler(async (_req, res) => {
    res.json(await createJsonBackup("manual"));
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
}

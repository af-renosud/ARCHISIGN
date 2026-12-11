import { storage } from "../storage";
import { uploadBackup } from "../fileStorage";
import type { Backup } from "@shared/schema";

/**
 * JSON backup: live envelopes with their signers, settings and rollback
 * versions, written to Object Storage (`<prefix>/backups/`) and listed in the
 * backups table. Used by Settings → Backups and the restore drill
 * (scripts/backup-restore-drill.ts), which restores exactly this format.
 */
export async function createJsonBackup(label: "manual" | "drill" = "manual"): Promise<Backup> {
  const backupData = {
    exportedAt: new Date().toISOString(),
    envelopes: await storage.getEnvelopes(),
    settings: await storage.getAllSettings(),
    rollbackVersions: await storage.getRollbackVersions(),
  };
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `archisign-backup-${label}-${timestamp}.json`;
  await uploadBackup(filename, JSON.stringify(backupData, null, 2));
  return storage.createBackup({ filename });
}

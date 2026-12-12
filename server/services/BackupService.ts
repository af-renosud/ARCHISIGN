import { asc } from "drizzle-orm";
import { db } from "../db";
import { uploadBackup } from "../fileStorage";
import { storage } from "../storage";
import {
  annotations,
  auditEvents,
  communicationLogs,
  contacts,
  envelopes,
  rollbackVersions,
  settings,
  signers,
  webhookDeliveries,
  type Backup,
  type Signer,
} from "@shared/schema";

/** Current backup file format. Format 1 (no `formatVersion` field) held only envelopes, signers, settings and rollback versions. */
export const BACKUP_FORMAT_VERSION = 2;

/**
 * JSON backup written to Object Storage (`<prefix>/backups/`) and listed in
 * the backups table. Used by Settings → Backups and the restore drill
 * (scripts/backup-restore-drill.ts), which restores exactly this format.
 *
 * Contents: every envelope (soft-deleted ones too, so continuation links
 * survive) with its signers, plus field placements (annotations), the audit
 * trail, communication logs, contacts, the webhook delivery ledger, settings
 * and rollback versions. All tables are read in one repeatable-read
 * transaction so the sections are a consistent snapshot (no annotation or
 * audit event without its envelope).
 */
export async function createJsonBackup(label: "manual" | "drill" = "manual"): Promise<Backup> {
  const backupData = await db.transaction(
    async (tx) => {
      const allEnvelopes = await tx.select().from(envelopes).orderBy(asc(envelopes.id));
      const allSigners = await tx.select().from(signers).orderBy(asc(signers.id));
      const signersByEnvelope = new Map<number, Signer[]>();
      for (const s of allSigners) {
        const list = signersByEnvelope.get(s.envelopeId) ?? [];
        list.push(s);
        signersByEnvelope.set(s.envelopeId, list);
      }
      return {
        formatVersion: BACKUP_FORMAT_VERSION,
        exportedAt: new Date().toISOString(),
        envelopes: allEnvelopes.map((e) => ({ ...e, signers: signersByEnvelope.get(e.id) ?? [] })),
        annotations: await tx.select().from(annotations).orderBy(asc(annotations.id)),
        auditEvents: await tx.select().from(auditEvents).orderBy(asc(auditEvents.id)),
        communicationLogs: await tx.select().from(communicationLogs).orderBy(asc(communicationLogs.id)),
        contacts: await tx.select().from(contacts).orderBy(asc(contacts.id)),
        webhookDeliveries: await tx.select().from(webhookDeliveries).orderBy(asc(webhookDeliveries.id)),
        settings: await tx.select().from(settings),
        rollbackVersions: await tx.select().from(rollbackVersions).orderBy(asc(rollbackVersions.id)),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `archisign-backup-${label}-${timestamp}.json`;
  await uploadBackup(filename, JSON.stringify(backupData, null, 2));
  return storage.createBackup({ filename });
}

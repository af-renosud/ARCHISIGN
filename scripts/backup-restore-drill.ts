/**
 * Backup-restore drill.
 *
 * Restores the latest ArchiSign JSON backup into a throwaway PostgreSQL
 * database, then checks that the restore is complete and faithful:
 *   1. row counts in the restored database match the backup file, for every
 *      table the backup holds (envelopes incl. soft-deleted, signers, field
 *      placements, audit trail, communication logs, contacts, webhook ledger,
 *      settings, rollback versions), and every restored envelope keeps exactly
 *      the audit events the backup recorded for it;
 *   2. signed envelopes in the backup still match the live database
 *      (document hash and signed-file location are immutable once signed);
 *   3. for a sample of restored signed envelopes (newest first), the stored
 *      signed PDF is downloaded and its embedded envelope id and document hash
 *      match the restored record. Records whose file is missing from storage
 *      are counted (WARN; the nightly integrity check opens incidents for
 *      them); the drill FAILs if no signed document can be verified at all.
 * The throwaway database is dropped at the end (unless --keep).
 *
 * Usage:
 *   npx tsx scripts/backup-restore-drill.ts [--fresh | --file <backup.json>] [--sample <n>] [--keep]
 *
 * Older backups (format 1: envelopes, signers, settings, rollback versions
 * only) still restore; the sections they lack are reported as WARN.
 *
 * Without options it uses the newest backup listed under Settings → Backups.
 * --fresh first takes a new backup of the current database (same code as the
 * Backups page; it adds one backup file and one backups row) and drills that.
 * Apart from --fresh it never writes to the source database or storage. Refuses to run in a
 * deployment. Exit code 0 = PASS, 1 = FAIL.
 */
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { getTableColumns, getTableName, type Table } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import * as schema from "../shared/schema";

type Row = Record<string, unknown>;
interface BackupFile {
  formatVersion?: number;
  exportedAt: string;
  envelopes: Array<Row & { id: number; signers?: Row[] }>;
  settings: Row[];
  rollbackVersions: Row[];
  // Added in format 2; absent from older backups.
  annotations?: Row[];
  auditEvents?: Row[];
  communicationLogs?: Row[];
  contacts?: Row[];
  webhookDeliveries?: Row[];
}

/** Sections added in backup format 2, in foreign-key-safe restore order. */
const OPTIONAL_SECTIONS = [
  { key: "annotations", table: schema.annotations, label: "field placements" },
  { key: "auditEvents", table: schema.auditEvents, label: "audit trail" },
  { key: "communicationLogs", table: schema.communicationLogs, label: "communication logs" },
  { key: "contacts", table: schema.contacts, label: "contacts" },
  { key: "webhookDeliveries", table: schema.webhookDeliveries, label: "webhook ledger" },
] as const;
type Status = "PASS" | "WARN" | "FAIL";

const results: Array<{ status: Status; check: string; detail: string }> = [];
function record(status: Status, check: string, detail: string) {
  results.push({ status, check, detail });
  console.log(`  ${status.padEnd(4)}  ${check}: ${detail}`);
}

function parseArgs(argv: string[]) {
  const args = { file: undefined as string | undefined, sample: 5, keep: false, fresh: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--file") args.file = argv[++i];
    else if (a === "--sample") args.sample = Math.max(1, Number(argv[++i]) || 5);
    else if (a === "--keep") args.keep = true;
    else if (a === "--fresh") args.fresh = true;
    else if (a === "--help" || a === "-h") {
      console.log("Usage: npx tsx scripts/backup-restore-drill.ts [--fresh | --file <backup.json>] [--sample <n>] [--keep]");
      process.exit(0);
    } else throw new Error(`Unknown argument: ${a}`);
  }
  if (args.fresh && args.file) throw new Error("Use either --fresh or --file, not both");
  return args;
}

/**
 * Inserts backup rows (drizzle property names) with their original ids.
 * Ids are identity columns, so rows go in with OVERRIDING SYSTEM VALUE;
 * json_populate_recordset converts ISO timestamps and JSON values.
 */
async function restoreRows(pool: pg.Pool, table: Table, rows: Row[]) {
  const columns = Object.entries(getTableColumns(table));
  const tableName = getTableName(table);
  const names = columns.map(([, col]) => `"${col.name}"`).join(", ");
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200).map((row) => {
      const out: Row = {};
      for (const [key, col] of columns) if (key in row) out[col.name] = row[key];
      return out;
    });
    if (chunk.length === 0) continue;
    await pool.query(
      `INSERT INTO "${tableName}" (${names}) OVERRIDING SYSTEM VALUE
       SELECT ${names} FROM json_populate_recordset(NULL::"${tableName}", $1::json)`,
      [JSON.stringify(chunk)],
    );
  }
}

async function loadBackup(file: string | undefined, fresh: boolean): Promise<{ name: string; data: BackupFile }> {
  if (file) return { name: file, data: JSON.parse(await readFile(file, "utf8")) };
  if (fresh) {
    const { createJsonBackup } = await import("../server/services/BackupService");
    const created = await createJsonBackup("drill");
    console.log(`  took a fresh backup: ${created.filename}`);
  }
  const { storage } = await import("../server/storage");
  const { downloadBackup } = await import("../server/fileStorage");
  const backups = await storage.getBackups();
  if (backups.length === 0) throw new Error("No backups exist. Create one under Settings → Backups first.");
  const latest = backups[0];
  const raw = await downloadBackup(latest.filename);
  if (!raw) throw new Error(`Backup ${latest.filename} is listed but its file could not be downloaded.`);
  return { name: latest.filename, data: JSON.parse(raw) };
}

function withDatabase(url: string, dbName: string): string {
  const u = new URL(url);
  u.pathname = `/${dbName}`;
  return u.toString();
}

async function main() {
  if (process.env.REPLIT_DEPLOYMENT || process.env.NODE_ENV === "production") {
    console.error("Refusing to run in a deployment. Run the drill from the development workspace.");
    process.exit(2);
  }
  const sourceUrl = process.env.DATABASE_URL;
  if (!sourceUrl) throw new Error("DATABASE_URL is not set");
  const args = parseArgs(process.argv.slice(2));

  console.log("ArchiSign backup-restore drill");
  const { name, data } = await loadBackup(args.file, args.fresh);
  const backupSigners = data.envelopes.flatMap((e) => e.signers ?? []);
  console.log(`  backup: ${name} (exported ${data.exportedAt})`);
  const deletedCount = data.envelopes.filter((e) => e.deletedAt != null).length;
  const sectionSummary = OPTIONAL_SECTIONS.map(({ key, label }) => `${data[key] ? data[key]!.length : "no"} ${label}`).join(", ");
  console.log(`  format: ${data.formatVersion ?? 1}`);
  console.log(`  contents: ${data.envelopes.length} envelopes (${deletedCount} soft-deleted), ${backupSigners.length} signers, ${sectionSummary}, ${data.settings.length} settings, ${data.rollbackVersions.length} rollback versions`);
  const absentSections = OPTIONAL_SECTIONS.filter(({ key }) => !Array.isArray(data[key]));
  if (absentSections.length > 0) {
    record("WARN", "backup coverage", `older backup format without ${absentSections.map((x) => x.label).join(", ")}; those tables are not restored`);
  } else {
    record("PASS", "backup coverage", "backup includes field placements, audit trail, communication logs, contacts and webhook ledger");
  }

  const ageDays = (Date.now() - Date.parse(data.exportedAt)) / 86_400_000;
  if (ageDays > 35) record("WARN", "backup age", `latest backup is ${Math.floor(ageDays)} days old; create a fresh one before the drill`);
  else record("PASS", "backup age", `${Math.floor(ageDays)} day(s) old`);

  const drillDb = `archisign_drill_${new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14)}`;
  const drillUrl = withDatabase(sourceUrl, drillDb);
  const admin = new pg.Client({ connectionString: sourceUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${drillDb}"`);
  console.log(`  created throwaway database ${drillDb}`);

  const drillPool = new pg.Pool({ connectionString: drillUrl });
  try {
    // 1. Schema: same push the app uses, against the empty throwaway database only.
    const push = spawnSync("npx", ["drizzle-kit", "push"], {
      env: { ...process.env, DATABASE_URL: drillUrl },
      encoding: "utf8",
      input: "",
    });
    if (push.status !== 0) throw new Error(`schema push into the drill database failed:\n${push.stdout}\n${push.stderr}`);
    record("PASS", "schema", "current schema created in the throwaway database");

    // 2. Restore.
    const ids = new Set(data.envelopes.map((e) => e.id));
    const envelopeRows: Row[] = [...data.envelopes].sort((a, b) => a.id - b.id).map((e) => {
      const { signers: _signers, ...row } = e;
      if (row.parentEnvelopeId != null && !ids.has(row.parentEnvelopeId as number)) {
        record("WARN", "lineage", `envelope ${e.id} continues envelope ${row.parentEnvelopeId}, which is not in the backup (deleted); link cleared in the restore`);
        return { ...row, parentEnvelopeId: null };
      }
      return row;
    });
    await restoreRows(drillPool, schema.envelopes, envelopeRows);
    await restoreRows(drillPool, schema.signers, backupSigners);
    await restoreRows(drillPool, schema.settings, data.settings);
    await restoreRows(drillPool, schema.rollbackVersions, data.rollbackVersions);
    for (const { key, table } of OPTIONAL_SECTIONS) {
      const rows = data[key];
      if (Array.isArray(rows)) await restoreRows(drillPool, table, rows);
    }
    const identityTables = ["envelopes", "signers", "rollback_versions", ...OPTIONAL_SECTIONS.filter(({ key }) => Array.isArray(data[key])).map(({ table }) => getTableName(table))];
    for (const t of identityTables) {
      // Keep the restored database usable: new rows continue after the restored ids.
      await drillPool.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM ${t}), 1))`);
    }

    // 3. Row counts.
    const expected: Record<string, number> = {
      envelopes: data.envelopes.length,
      signers: backupSigners.length,
      settings: data.settings.length,
      rollback_versions: data.rollbackVersions.length,
    };
    for (const { key, table } of OPTIONAL_SECTIONS) {
      const rows = data[key];
      if (Array.isArray(rows)) expected[getTableName(table)] = rows.length;
    }
    for (const [table, count] of Object.entries(expected)) {
      const { rows } = await drillPool.query(`SELECT COUNT(*)::int AS n FROM ${table}`);
      record(rows[0].n === count ? "PASS" : "FAIL", `row count ${table}`, `restored ${rows[0].n}, backup ${count}`);
    }

    // 3b. Every restored envelope keeps exactly the audit events the backup recorded for it.
    if (Array.isArray(data.auditEvents)) {
      const backupAudit = new Map<number, number>();
      for (const ev of data.auditEvents) {
        if (ev.envelopeId == null) continue;
        const id = ev.envelopeId as number;
        backupAudit.set(id, (backupAudit.get(id) ?? 0) + 1);
      }
      const { rows: restoredAudit } = await drillPool.query(
        "SELECT e.id, COUNT(a.id)::int AS n FROM envelopes e LEFT JOIN audit_events a ON a.envelope_id = e.id GROUP BY e.id",
      );
      const differing: number[] = [];
      let withoutEvents = 0;
      for (const r of restoredAudit) {
        if (r.n !== (backupAudit.get(r.id) ?? 0)) differing.push(r.id);
        if (r.n === 0) withoutEvents++;
      }
      const orphaned = [...backupAudit.keys()].filter((id) => !ids.has(id));
      if (differing.length > 0 || orphaned.length > 0) {
        record("FAIL", "audit trail per envelope", `${differing.length} restored envelope(s) differ from the backup (${differing.slice(0, 10).join(", ")}), ${orphaned.length} envelope id(s) with audit events missing from the backup`);
      } else {
        record("PASS", "audit trail per envelope", `all ${restoredAudit.length} restored envelopes keep their audit events (${withoutEvents} had none in the backup)`);
      }
    }

    // 4. Signed envelopes must agree with the live database (immutable once signed).
    const signedInBackup = data.envelopes.filter((e) => e.status === "signed" && e.documentHash);
    const { rows: live } = await admin.query(
      "SELECT id, document_hash, signed_pdf_url FROM envelopes WHERE id = ANY($1::int[])",
      [signedInBackup.map((e) => e.id)],
    );
    const liveById = new Map(live.map((r) => [r.id as number, r]));
    let mismatched = 0;
    let missingLive = 0;
    for (const e of signedInBackup) {
      const l = liveById.get(e.id);
      if (!l) { missingLive++; continue; }
      if (l.document_hash !== e.documentHash || l.signed_pdf_url !== e.signedPdfUrl) mismatched++;
    }
    record(mismatched === 0 ? "PASS" : "FAIL", "signed records vs live", `${signedInBackup.length - missingLive - mismatched} match, ${mismatched} differ`);
    if (missingLive > 0) record("WARN", "signed records vs live", `${missingLive} signed envelope(s) in the backup no longer exist in the live database`);

    // 5. Stored signed PDFs must carry the restored hashes. Newest first,
    // until `sample` documents are verified.
    const { rows: candidates } = await drillPool.query(
      `SELECT id, document_hash, signed_pdf_url FROM envelopes
       WHERE status = 'signed' AND document_hash IS NOT NULL AND signed_pdf_url IS NOT NULL
       ORDER BY id DESC`,
    );
    const { downloadFile } = await import("../server/fileStorage");
    let verified = 0;
    const missing: number[] = [];
    for (const r of candidates) {
      if (verified >= args.sample) break;
      const check = `signed PDF envelope ${r.id}`;
      const file = await downloadFile(r.signed_pdf_url).catch(() => null);
      if (!file) { missing.push(r.id); continue; }
      let keywords = "";
      try {
        keywords = String((await PDFDocument.load(file.data)).getKeywords() ?? "");
      } catch {
        record("FAIL", check, "file does not parse as a PDF");
        continue;
      }
      const hash = keywords.match(/hash:([0-9a-f]{64})/)?.[1];
      const env = keywords.match(/envelope:(\d+)/)?.[1];
      if (!hash) { record("WARN", check, "no embedded hash (signed before hash embedding)"); continue; }
      if (hash !== r.document_hash || Number(env) !== r.id) record("FAIL", check, "embedded hash or envelope id differs from the restored record");
      else { verified++; record("PASS", check, `embedded hash ${hash.slice(0, 12)}… matches`); }
    }
    if (missing.length > 0) {
      record("WARN", "signed files in storage", `${missing.length} signed record(s) checked have no file in storage (envelopes ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? ", …" : ""}); the nightly integrity check opens incidents for these`);
    }
    if (candidates.length === 0) record("WARN", "signed-document hashes", "backup contains no signed envelopes with a recorded hash");
    else if (verified === 0) record("FAIL", "signed-document hashes", "no stored signed document could be verified against the restored records");
  } finally {
    await drillPool.end();
    if (args.keep) {
      console.log(`  kept throwaway database ${drillDb} (drop it with: DROP DATABASE "${drillDb}")`);
    } else {
      await admin.query(`DROP DATABASE IF EXISTS "${drillDb}"`);
      console.log(`  dropped throwaway database ${drillDb}`);
    }
    await admin.end();
  }

  const failed = results.filter((r) => r.status === "FAIL").length;
  const warned = results.filter((r) => r.status === "WARN").length;
  console.log(`\nRESULT: ${failed ? "FAIL" : "PASS"} (${results.length - failed - warned} pass, ${warned} warn, ${failed} fail)`);
  console.log("Not covered by the JSON backup: login sessions, the contact bulk-import dedup ledger, wishlist items and the backups list itself.");
  process.exit(failed ? 1 : 0);
}

main().catch((err: any) => {
  // Drizzle query errors embed every bound value; print only the database reason.
  const cause = err?.cause?.message;
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Drill aborted: ${cause ?? message.slice(0, 500)}`);
  process.exit(1);
});

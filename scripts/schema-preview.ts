/**
 * Database-change preview (read-only). Part of the pre-publish gate.
 *
 * 1. Pending push: compares the code schema (shared/schema.ts) with the
 *    database in DATABASE_URL using drizzle-kit's push planner, prints the
 *    statements a push WOULD run, and never applies them.
 * 2. Production comparison (optional): compares the development database's
 *    catalog with a production catalog snapshot (JSON) captured by a
 *    read-only query (see CATALOG_SQL / `--print-catalog-sql`). Publishing
 *    makes production match development, so anything production has that
 *    development lacks would be dropped or changed.
 *
 * Destructive findings (dropped tables/columns/enum values, type changes,
 * nullability tightening) give NO-GO unless acknowledged by key in
 * ARCHISIGN_SCHEMA_ACK (comma-separated), e.g.
 *   ARCHISIGN_SCHEMA_ACK="drop-column:envelopes.legacy_flag"
 *
 * Usage:
 *   npx tsx scripts/schema-preview.ts [--prod-catalog <file.json>]
 *   npx tsx scripts/schema-preview.ts --print-catalog-sql
 *
 * No migration files are written; nothing is applied.
 */
import { readFileSync } from "fs";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { pushSchema } from "drizzle-kit/api";
import * as schema from "../shared/schema";
import { classifyStatements, compareCatalogs, type Catalog, type Finding } from "./schema-preview-lib";

export const CATALOG_SQL = `SELECT json_build_object(
  'columns', COALESCE((SELECT json_agg(json_build_object(
      'table', c.table_name, 'column', c.column_name,
      'type', CASE WHEN c.data_type = 'USER-DEFINED' THEN c.udt_name ELSE c.data_type END,
      'nullable', c.is_nullable = 'YES') ORDER BY c.table_name, c.column_name)
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'), '[]'::json),
  'enums', COALESCE((SELECT json_agg(json_build_object('name', ty.typname, 'value', e.enumlabel) ORDER BY ty.typname, e.enumsortorder)
    FROM pg_type ty JOIN pg_enum e ON e.enumtypid = ty.oid
    JOIN pg_namespace n ON n.oid = ty.typnamespace WHERE n.nspname = 'public'), '[]'::json)
) AS catalog`;

function parseArgs(argv: string[]) {
  const i = argv.indexOf("--prod-catalog");
  return { prodCatalog: i >= 0 ? argv[i + 1] : undefined, printSql: argv.includes("--print-catalog-sql") };
}

function printFindings(title: string, findings: Finding[], acked: Set<string>) {
  console.log(`\n${title}`);
  if (findings.length === 0) {
    console.log("  none");
    return;
  }
  for (const f of findings) {
    const tag = f.destructive ? (acked.has(f.key) ? "ACKNOWLEDGED" : "DESTRUCTIVE") : "safe";
    console.log(`  [${tag}] ${f.key}  ${f.detail}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.printSql) {
    console.log(CATALOG_SQL);
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL must point at the development database");
  if (process.env.NODE_ENV === "production" || process.env.REPLIT_DEPLOYMENT === "1") {
    throw new Error("Refusing to run the schema preview inside a production deployment");
  }
  const acked = new Set((process.env.ARCHISIGN_SCHEMA_ACK || "").split(",").map((s) => s.trim()).filter(Boolean));

  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  let blocking: Finding[] = [];
  try {
    const db = drizzle(pool);
    // Plan only; `apply` is never called.
    const plan = await pushSchema(schema as Record<string, unknown>, db as never);
    const pending = classifyStatements(plan.statementsToExecute);
    console.log("Database-change preview (read-only; nothing is applied)");
    console.log(`\n1. Code schema vs development database: ${plan.statementsToExecute.length} pending statement(s)`);
    for (const s of plan.statementsToExecute) console.log(`  ${s.replace(/\s+/g, " ").trim()}`);
    for (const w of plan.warnings) console.log(`  warning: ${w}`);
    printFindings("   Classification:", pending, acked);
    blocking = blocking.concat(pending.filter((f) => f.destructive && !acked.has(f.key)));
    if (plan.hasDataLoss && pending.every((f) => !f.destructive)) {
      blocking.push({ key: "data-loss:unclassified", detail: "drizzle reports possible data loss", destructive: true });
    }

    if (args.prodCatalog) {
      const prod: Catalog = JSON.parse(readFileSync(args.prodCatalog, "utf-8"));
      const devRow = await pool.query(CATALOG_SQL);
      const dev: Catalog = devRow.rows[0].catalog;
      const diff = compareCatalogs(prod, dev);
      console.log(`\n2. Development vs production (what publishing would change): ${diff.length} difference(s)`);
      printFindings("   Classification:", diff, acked);
      blocking = blocking.concat(diff.filter((f) => f.destructive && !acked.has(f.key)));
    } else {
      console.log("\n2. Development vs production: SKIPPED (no --prod-catalog snapshot given; see replit.md)");
    }
  } finally {
    await pool.end();
  }

  if (blocking.length > 0) {
    console.log(`\nNO-GO: ${blocking.length} unacknowledged destructive change(s):`);
    for (const f of blocking) console.log(`  ${f.key}`);
    console.log("If intended, set ARCHISIGN_SCHEMA_ACK to the comma-separated keys above and re-run.");
    process.exit(1);
  }
  console.log("\nNo unacknowledged destructive database changes.");
}

main().catch((err) => {
  console.error(`Schema preview failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

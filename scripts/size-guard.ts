/**
 * Size guard: fails when code grows past the limits in
 * scripts/size-guard.baseline.json.
 *
 *   npx tsx scripts/size-guard.ts            check (exit 1 on any violation)
 *   npx tsx scripts/size-guard.ts --update   lower the limits to today's numbers
 *                                            (never raises; records history)
 *   npx tsx scripts/size-guard.ts --report   print the measurements
 *
 * Raising a limit: edit "limits" and append a "history" entry with
 * from/to and a written reason. The check rejects unrecorded changes and
 * raises without a reason. Rules are in replit.md ("Code size and clean-up").
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Baseline, type FileMeasure, checkLimits, isMeasured, measureSource, tighten, totalsOf, validateBaseline } from "./size-guard-lib";

const BASELINE = "scripts/size-guard.baseline.json";

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "public") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (isMeasured(p)) out.push(p);
  }
  return out;
}

function measureAll(): FileMeasure[] {
  return ["client/src", "server", "shared"].flatMap((d) => walk(d)).sort().map((p) => measureSource(p, readFileSync(p, "utf8")));
}

const mode = process.argv[2] ?? "--check";
const files = measureAll();
const baseline: Baseline = JSON.parse(readFileSync(BASELINE, "utf8"));

if (mode === "--report") {
  const t = totalsOf(files);
  console.log(`files ${files.length}, lines ${files.reduce((s, f) => s + f.lines, 0)}`);
  console.log(`any ${t.any}, empty catch {} ${t.emptyCatch}, empty .catch(() => {}) ${t.emptyCatchCallback}`);
  for (const f of [...files].sort((a, b) => b.lines - a.lines).slice(0, 10)) console.log(`  ${String(f.lines).padStart(5)}  ${f.path}`);
  for (const p of Object.keys(baseline.limits.mainFiles)) {
    const f = files.find((x) => x.path === p);
    if (f) console.log(`main file ${p}: ${f.lines} lines, ${f.routes} routes, ${f.mounts} app.use`);
  }
  process.exit(0);
}

const baselineErrors = validateBaseline(baseline);
if (baselineErrors.length > 0) {
  console.error("Size guard baseline is invalid:");
  for (const e of baselineErrors) console.error(`  - ${e}`);
  process.exit(1);
}

if (mode === "--update") {
  const { limits, changes } = tighten(baseline.limits, files, new Date().toISOString().slice(0, 10));
  if (changes.length === 0) {
    console.log("Size guard: no limit can be lowered.");
  } else {
    writeFileSync(BASELINE, JSON.stringify({ ...baseline, limits, history: [...baseline.history, ...changes] }, null, 2) + "\n");
    for (const c of changes) {
      const next = c.to === null ? "removed" : String(c.to);
      console.log(`  lowered ${c.key}: ${c.from} -> ${next}`);
    }
  }
}

const errors = checkLimits(baseline.limits, files);
if (errors.length > 0) {
  console.error("Size guard: FAIL");
  for (const e of errors) console.error(`  - ${e}`);
  console.error("Shrink the code, or raise the limit with a written reason in the baseline history (see replit.md).");
  process.exit(1);
}
const t = totalsOf(files);
console.log(`Size guard: PASS (${files.length} files; any ${t.any}/${baseline.limits.totals.any}; empty catch ${t.emptyCatch}/${baseline.limits.totals.emptyCatch}; empty .catch handlers ${t.emptyCatchCallback}/${baseline.limits.totals.emptyCatchCallback})`);

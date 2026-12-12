/**
 * Size guard: pure measurement and comparison logic (see scripts/size-guard.ts).
 *
 * Measures application code (client/src, server, shared; tests excluded) and
 * compares it with the limits in scripts/size-guard.baseline.json. Limits can
 * only go down automatically (`--update`). Any change to a limit must be
 * recorded in the baseline's history; a raise needs a written reason.
 */
import ts from "typescript";

export interface MainFileLimit {
  lines: number;
  /** app.get/post/put/patch/delete/all calls in the file. */
  routes: number;
  /** app.use calls in the file (middleware and router mounts). */
  mounts: number;
}

export interface Limits {
  maxFileLines: number;
  mainFiles: Record<string, MainFileLimit>;
  /** Files already over maxFileLines, with the most lines they may have. */
  oversized: Record<string, number>;
  totals: { any: number; emptyCatch: number; emptyCatchCallback: number };
}

export interface HistoryEntry {
  date: string;
  /** Dotted path of the limit, e.g. "totals.any", "oversized.server/routes.ts" ("null" = removed). */
  key: string;
  from: number | null;
  to: number | null;
  reason: string;
}

export interface Baseline {
  description?: string;
  initial: Limits;
  history: HistoryEntry[];
  limits: Limits;
}

export interface FileMeasure {
  path: string;
  lines: number;
  any: number;
  emptyCatch: number;
  emptyCatchCallback: number;
  routes: number;
  mounts: number;
}

export const MIN_REASON_LENGTH = 15;
const ROUTE_METHODS = new Set(["get", "post", "put", "patch", "delete", "all"]);

/** Files the guard measures: application code only, not tests. */
export function isMeasured(path: string): boolean {
  if (!/^(client\/src|server|shared)\//.test(path)) return false;
  if (!/\.(ts|tsx|js|mjs|cjs)$/.test(path)) return false;
  if (/(^|\/)__tests__\//.test(path) || /\.(test|spec)\.[a-z]+$/.test(path)) return false;
  return true;
}

/** Same as `wc -l`: the number of newline characters. */
export function countLines(source: string): number {
  let n = 0;
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) n++;
  return n;
}

function isEmptyFunction(node: ts.Node | undefined): boolean {
  if (!node || !(ts.isArrowFunction(node) || ts.isFunctionExpression(node))) return false;
  return ts.isBlock(node.body) && node.body.statements.length === 0;
}

export function measureSource(path: string, source: string): FileMeasure {
  const kind = path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const m: FileMeasure = { path, lines: countLines(source), any: 0, emptyCatch: 0, emptyCatchCallback: 0, routes: 0, mounts: 0 };
  const visit = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) m.any++;
    if (ts.isCatchClause(node) && node.block.statements.length === 0) m.emptyCatch++;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text;
      if (name === "catch" && isEmptyFunction(node.arguments[0])) m.emptyCatchCallback++;
      const target = node.expression.expression;
      if (ts.isIdentifier(target) && target.text === "app") {
        if (ROUTE_METHODS.has(name)) m.routes++;
        else if (name === "use") m.mounts++;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return m;
}

export function totalsOf(files: FileMeasure[]): Limits["totals"] {
  return files.reduce(
    (t, f) => ({ any: t.any + f.any, emptyCatch: t.emptyCatch + f.emptyCatch, emptyCatchCallback: t.emptyCatchCallback + f.emptyCatchCallback }),
    { any: 0, emptyCatch: 0, emptyCatchCallback: 0 },
  );
}

/** Flattens limits into dotted keys so history can be replayed. */
export function flattenLimits(l: Limits): Record<string, number> {
  const out: Record<string, number> = { maxFileLines: l.maxFileLines };
  for (const [f, v] of Object.entries(l.mainFiles)) {
    out[`mainFiles.${f}.lines`] = v.lines;
    out[`mainFiles.${f}.routes`] = v.routes;
    out[`mainFiles.${f}.mounts`] = v.mounts;
  }
  for (const [f, v] of Object.entries(l.oversized)) out[`oversized.${f}`] = v;
  for (const [k, v] of Object.entries(l.totals)) out[`totals.${k}`] = v;
  return out;
}

/** Problems with the baseline file itself: unrecorded or unexplained limit changes. */
export function validateBaseline(b: Baseline): string[] {
  const errors: string[] = [];
  const replay = flattenLimits(b.initial) as Record<string, number | null>;
  for (const [i, h] of b.history.entries()) {
    const label = `history entry ${i + 1} (${h.key})`;
    const current = h.key in replay ? replay[h.key] : null;
    if (current !== h.from) errors.push(`${label}: "from" is ${h.from} but the limit was ${current}`);
    const raised = h.to !== null && (h.from === null || h.to > h.from);
    if (raised && (!h.reason || h.reason.trim().length < MIN_REASON_LENGTH)) {
      errors.push(`${label}: raising a limit needs a written reason (at least ${MIN_REASON_LENGTH} characters)`);
    }
    if (h.to === null) delete replay[h.key];
    else replay[h.key] = h.to;
  }
  const actual = flattenLimits(b.limits);
  const keys = new Set([...Object.keys(replay), ...Object.keys(actual)]);
  for (const k of keys) {
    if (replay[k] !== actual[k]) {
      errors.push(`limit ${k} is ${actual[k] ?? "absent"} but its recorded history gives ${replay[k] ?? "absent"}; record every change in "history" (raises need a reason)`);
    }
  }
  return errors;
}

/** Violations of the limits by the measured code. */
export function checkLimits(limits: Limits, files: FileMeasure[]): string[] {
  const errors: string[] = [];
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const [path, lim] of Object.entries(limits.mainFiles)) {
    const f = byPath.get(path);
    if (!f) { errors.push(`${path}: main file not found`); continue; }
    if (f.lines > lim.lines) errors.push(`${path}: ${f.lines} lines, limit ${lim.lines} (the main server files may not grow)`);
    if (f.routes > lim.routes) errors.push(`${path}: ${f.routes} routes, limit ${lim.routes} (add new routes in server/routes/*.ts)`);
    if (f.mounts > lim.mounts) errors.push(`${path}: ${f.mounts} app.use calls, limit ${lim.mounts}`);
  }
  for (const f of files) {
    const cap = limits.oversized[f.path];
    if (cap !== undefined) {
      if (f.lines > cap) errors.push(`${f.path}: ${f.lines} lines, limit ${cap} (already over ${limits.maxFileLines}; it may only shrink)`);
    } else if (f.lines > limits.maxFileLines) {
      errors.push(`${f.path}: ${f.lines} lines, over the ${limits.maxFileLines}-line limit for files`);
    }
  }
  const t = totalsOf(files);
  const names: Record<keyof Limits["totals"], string> = {
    any: "uses of any",
    emptyCatch: "empty catch {} blocks",
    emptyCatchCallback: "empty .catch(() => {}) handlers",
  };
  for (const k of Object.keys(names) as Array<keyof Limits["totals"]>) {
    if (t[k] > limits.totals[k]) errors.push(`${names[k]}: ${t[k]}, limit ${limits.totals[k]}`);
  }
  return errors;
}

/** Lowers limits to the measured values. Never raises. Returns history entries for each change. */
export function tighten(limits: Limits, files: FileMeasure[], date: string): { limits: Limits; changes: HistoryEntry[] } {
  const next: Limits = structuredClone(limits);
  const changes: HistoryEntry[] = [];
  const lower = (key: string, from: number, to: number, set: (v: number) => void) => {
    if (to < from) { set(to); changes.push({ date, key, from, to, reason: "lowered automatically after clean-up" }); }
  };
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const [path, lim] of Object.entries(next.mainFiles)) {
    const f = byPath.get(path);
    if (!f) continue;
    lower(`mainFiles.${path}.lines`, lim.lines, f.lines, (v) => { lim.lines = v; });
    lower(`mainFiles.${path}.routes`, lim.routes, f.routes, (v) => { lim.routes = v; });
    lower(`mainFiles.${path}.mounts`, lim.mounts, f.mounts, (v) => { lim.mounts = v; });
  }
  for (const [path, cap] of Object.entries(next.oversized)) {
    const f = byPath.get(path);
    if (!f || f.lines <= next.maxFileLines) {
      delete next.oversized[path];
      changes.push({ date, key: `oversized.${path}`, from: cap, to: null, reason: f ? `now within the ${next.maxFileLines}-line limit` : "file removed" });
    } else {
      lower(`oversized.${path}`, cap, f.lines, (v) => { next.oversized[path] = v; });
    }
  }
  const t = totalsOf(files);
  for (const k of Object.keys(next.totals) as Array<keyof Limits["totals"]>) {
    lower(`totals.${k}`, next.totals[k], t[k], (v) => { next.totals[k] = v; });
  }
  return { limits: next, changes };
}

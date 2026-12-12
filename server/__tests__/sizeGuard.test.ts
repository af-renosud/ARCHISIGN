import { test } from "node:test";
import assert from "node:assert/strict";
import {
  type Baseline,
  type Limits,
  checkLimits,
  isMeasured,
  measureSource,
  tighten,
  validateBaseline,
} from "../../scripts/size-guard-lib";

const limits = (): Limits => ({
  maxFileLines: 10,
  mainFiles: { "server/routes.ts": { lines: 6, routes: 2, mounts: 1 } },
  oversized: { "client/src/big.tsx": 12 },
  totals: { any: 2, emptyCatch: 1, emptyCatchCallback: 1 },
});

const file = (path: string, source: string) => measureSource(path, source);
const lines = (n: number) => "x;\n".repeat(n);

test("measures only application code, not tests", () => {
  assert.equal(isMeasured("server/routes.ts"), true);
  assert.equal(isMeasured("client/src/pages/a.tsx"), true);
  assert.equal(isMeasured("shared/schema.ts"), true);
  assert.equal(isMeasured("server/__tests__/a.test.ts"), false);
  assert.equal(isMeasured("server/a.test.ts"), false);
  assert.equal(isMeasured("scripts/size-guard.ts"), false);
  assert.equal(isMeasured("tests/e2e/a.spec.ts"), false);
});

test("counts any, empty catches, routes and mounts", () => {
  const m = measureSource("server/routes.ts", [
    "const a: any = 1; function f(b: any): any[] { return [b]; }",
    "try { a(); } catch { /* comment only */ }",
    "try { a(); } catch (e) { log(e); }",
    "p.catch(() => {}); p.catch(function () {}); p.catch((e) => log(e));",
    "app.get('/a', h); app.post('/b', h); app.use(mw); router.get('/c', h);",
    "",
  ].join("\n"));
  assert.equal(m.any, 3);
  assert.equal(m.emptyCatch, 1);
  assert.equal(m.emptyCatchCallback, 2);
  assert.equal(m.routes, 2);
  assert.equal(m.mounts, 1);
  assert.equal(m.lines, 5);
});

test("passes at the limits", () => {
  const files = [
    file("server/routes.ts", "app.get('/a', h);\napp.get('/b', h);\napp.use(m);\n"),
    file("client/src/big.tsx", lines(12)),
    file("client/src/ok.tsx", "const a: any = 1;\nconst b: any = 2;\ntry {} catch {}\np.catch(() => {});\n"),
  ];
  assert.deepEqual(checkLimits(limits(), files), []);
});

test("fails when the main file gains lines or routes", () => {
  const files = [file("server/routes.ts", "app.get('/a', h);\napp.get('/b', h);\napp.post('/c', h);\napp.use(m);\napp.use(n);\n\n\n")];
  const errors = checkLimits(limits(), files).join("\n");
  assert.match(errors, /7 lines, limit 6/);
  assert.match(errors, /3 routes, limit 2/);
  assert.match(errors, /2 app\.use calls, limit 1/);
});

test("fails when a new file passes the line limit or an oversized file grows", () => {
  const files = [
    file("server/routes.ts", ""),
    file("client/src/new.tsx", lines(11)),
    file("client/src/big.tsx", lines(13)),
  ];
  const errors = checkLimits(limits(), files).join("\n");
  assert.match(errors, /new\.tsx: 11 lines, over the 10-line limit/);
  assert.match(errors, /big\.tsx: 13 lines, limit 12/);
});

test("fails when totals rise", () => {
  const files = [
    file("server/routes.ts", ""),
    file("server/a.ts", "let a: any; let b: any; let c: any;\ntry {} catch {}\ntry {} catch {}\np.catch(() => {}); p.catch(() => {});\n"),
  ];
  const errors = checkLimits(limits(), files).join("\n");
  assert.match(errors, /uses of any: 3, limit 2/);
  assert.match(errors, /empty catch \{\} blocks: 2, limit 1/);
  assert.match(errors, /empty \.catch\(\(\) => \{\}\) handlers: 2, limit 1/);
});

test("tighten only lowers limits and drops files back under the limit", () => {
  const files = [
    file("server/routes.ts", "app.get('/a', h);\napp.use(m);\n"),
    file("client/src/big.tsx", lines(9)),
  ];
  const { limits: next, changes } = tighten(limits(), files, "2026-12-12");
  assert.deepEqual(next.mainFiles["server/routes.ts"], { lines: 2, routes: 1, mounts: 1 });
  assert.equal(next.oversized["client/src/big.tsx"], undefined);
  assert.deepEqual(next.totals, { any: 0, emptyCatch: 0, emptyCatchCallback: 0 });
  assert.ok(changes.every((c) => c.to === null || (c.from !== null && c.to < c.from)));
  const baseline: Baseline = { initial: limits(), history: changes, limits: next };
  assert.deepEqual(validateBaseline(baseline), []);

  const grown = [file("server/routes.ts", lines(50))];
  const again = tighten(limits(), grown, "2026-12-12");
  assert.equal(again.limits.mainFiles["server/routes.ts"].lines, 6);
});

test("baseline rejects an unrecorded limit change", () => {
  const raised = limits();
  raised.totals.any = 5;
  const errors = validateBaseline({ initial: limits(), history: [], limits: raised });
  assert.match(errors.join("\n"), /totals\.any is 5 but its recorded history gives 2/);
});

test("baseline rejects a raise without a written reason and accepts one with it", () => {
  const raised = limits();
  raised.totals.any = 5;
  const noReason = validateBaseline({
    initial: limits(),
    history: [{ date: "2026-12-12", key: "totals.any", from: 2, to: 5, reason: "" }],
    limits: raised,
  });
  assert.match(noReason.join("\n"), /raising a limit needs a written reason/);

  const withReason = validateBaseline({
    initial: limits(),
    history: [{ date: "2026-12-12", key: "totals.any", from: 2, to: 5, reason: "Third-party callback types are untyped upstream" }],
    limits: raised,
  });
  assert.deepEqual(withReason, []);
});

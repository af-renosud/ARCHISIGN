import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { registerSettingsRoutes } from "../settings";
import { startAreaApp, listRoutes, closeDbPool } from "./helpers/areaApp";

// Settings area (moved out of server/routes.ts). Read-only against the
// development database: no setting is written.

let ctx: Awaited<ReturnType<typeof startAreaApp>>;

before(async () => { ctx = await startAreaApp(registerSettingsRoutes); });
after(async () => { await ctx.close(); await closeDbPool(); });

test("registers the same settings routes in the same order", () => {
  assert.deepEqual(listRoutes(ctx.app), ["GET /api/settings", "GET /api/settings/:key", "PUT /api/settings"]);
});

test("lists settings", async () => {
  const res = await fetch(`${ctx.baseUrl}/api/settings`);
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(await res.json()));
});

test("unknown setting key returns 404", async () => {
  const res = await fetch(`${ctx.baseUrl}/api/settings/no-such-key-${Date.now()}`);
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "Setting not found" });
});

test("bulk update rejects a non-array body", async () => {
  const res = await fetch(`${ctx.baseUrl}/api/settings`, {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "x" }),
  });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "Expected array of settings" });
});

test("bulk update skips incomplete entries without writing", async () => {
  const res = await fetch(`${ctx.baseUrl}/api/settings`, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify([{ key: "only-key" }, { value: "v", label: "l" }]),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), []);
});

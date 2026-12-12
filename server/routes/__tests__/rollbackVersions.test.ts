import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { registerRollbackVersionRoutes } from "../rollbackVersions";
import { storage } from "../../storage";
import { startAreaApp, listRoutes, closeDbPool } from "./helpers/areaApp";

// Rollback-version area (moved out of server/routes.ts), against the
// development database. Every version created here is deleted afterwards.

let ctx: Awaited<ReturnType<typeof startAreaApp>>;
const createdIds: number[] = [];
const json = { "content-type": "application/json" };

before(async () => { ctx = await startAreaApp(registerRollbackVersionRoutes); });
after(async () => {
  for (const id of createdIds) await storage.deleteRollbackVersion(id);
  await ctx.close();
  await closeDbPool();
});

test("registers the same rollback-version routes in the same order", () => {
  assert.deepEqual(listRoutes(ctx.app), [
    "GET /api/rollback-versions", "POST /api/rollback-versions",
    "PATCH /api/rollback-versions/:id", "DELETE /api/rollback-versions/:id",
  ]);
});

test("rejects a version without a label", async () => {
  const res = await fetch(`${ctx.baseUrl}/api/rollback-versions`, { method: "POST", headers: json, body: JSON.stringify({ note: "x" }) });
  assert.equal(res.status, 400);
});

test("creates, updates, validates status and deletes a version", async () => {
  const label = `Rollback area test ${Date.now()}`;
  const created = await fetch(`${ctx.baseUrl}/api/rollback-versions`, { method: "POST", headers: json, body: JSON.stringify({ versionLabel: label }) });
  assert.equal(created.status, 200);
  const version = await created.json();
  createdIds.push(version.id);
  assert.equal(version.status, "active");

  const list = await (await fetch(`${ctx.baseUrl}/api/rollback-versions`)).json();
  assert.ok(list.some((v: { id: number }) => v.id === version.id));

  const bad = await fetch(`${ctx.baseUrl}/api/rollback-versions/${version.id}`, { method: "PATCH", headers: json, body: JSON.stringify({ status: "deleted" }) });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { message: "Invalid status" });

  const ok = await fetch(`${ctx.baseUrl}/api/rollback-versions/${version.id}`, {
    method: "PATCH", headers: json, body: JSON.stringify({ status: "superseded", note: "n", id: 999 }),
  });
  const updated = await ok.json();
  assert.equal(updated.status, "superseded");
  assert.equal(updated.note, "n");
  assert.equal(updated.id, version.id, "fields outside the allow-list are ignored");

  const deleted = await fetch(`${ctx.baseUrl}/api/rollback-versions/${version.id}`, { method: "DELETE" });
  assert.deepEqual(await deleted.json(), { success: true });
});

test("unknown version returns 404", async () => {
  const res = await fetch(`${ctx.baseUrl}/api/rollback-versions/2147483000`, { method: "PATCH", headers: json, body: JSON.stringify({ note: "x" }) });
  assert.equal(res.status, 404);
});

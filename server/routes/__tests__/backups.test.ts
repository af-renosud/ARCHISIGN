import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { registerBackupRoutes } from "../backups";
import { startAreaApp, listRoutes, closeDbPool } from "./helpers/areaApp";

// Backups area (moved out of server/routes.ts). Does not create backups:
// that writes to Object Storage and is covered by the backup-restore drill.

let ctx: Awaited<ReturnType<typeof startAreaApp>>;

before(async () => { ctx = await startAreaApp(registerBackupRoutes); });
after(async () => { await ctx.close(); await closeDbPool(); });

test("registers the same backup routes in the same order", () => {
  assert.deepEqual(listRoutes(ctx.app), [
    "GET /api/backups", "POST /api/backups", "GET /api/backups/:id/download", "DELETE /api/backups/:id",
  ]);
});

test("lists backups", async () => {
  const res = await fetch(`${ctx.baseUrl}/api/backups`);
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(await res.json()));
});

test("downloading an unknown backup returns 404", async () => {
  const res = await fetch(`${ctx.baseUrl}/api/backups/2147483000/download`);
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { message: "Backup not found" });
});

test("invalid backup ids are rejected", async () => {
  assert.equal((await fetch(`${ctx.baseUrl}/api/backups/abc/download`)).status, 400);
  assert.equal((await fetch(`${ctx.baseUrl}/api/backups/abc`, { method: "DELETE" })).status, 400);
});

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { registerWishlistRoutes } from "../wishlist";
import { storage } from "../../storage";
import { startAreaApp, listRoutes, closeDbPool } from "./helpers/areaApp";

// Wishlist area (moved out of server/routes.ts), against the development
// database. Every item created here is deleted afterwards.

let ctx: Awaited<ReturnType<typeof startAreaApp>>;
const createdIds: number[] = [];
const json = { "content-type": "application/json" };

before(async () => { ctx = await startAreaApp(registerWishlistRoutes); });
after(async () => {
  for (const id of createdIds) await storage.deleteWishlistItem(id);
  await ctx.close();
  await closeDbPool();
});

test("registers the same wishlist routes in the same order", () => {
  assert.deepEqual(listRoutes(ctx.app), [
    "GET /api/wishlist", "POST /api/wishlist", "PATCH /api/wishlist/:id", "DELETE /api/wishlist/:id",
  ]);
});

test("rejects an item without a title", async () => {
  const res = await fetch(`${ctx.baseUrl}/api/wishlist`, { method: "POST", headers: json, body: JSON.stringify({ kind: "function" }) });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).message, "Invalid data");
});

test("creates, lists, updates and deletes an item", async () => {
  const title = `Wishlist area test ${Date.now()}`;
  const created = await fetch(`${ctx.baseUrl}/api/wishlist`, { method: "POST", headers: json, body: JSON.stringify({ title }) });
  assert.equal(created.status, 201);
  const item = await created.json();
  createdIds.push(item.id);
  assert.equal(item.title, title);
  assert.equal(item.kind, "function");
  assert.equal(item.status, "open");

  const list = await (await fetch(`${ctx.baseUrl}/api/wishlist`)).json();
  assert.ok(list.some((i: { id: number }) => i.id === item.id));

  const patched = await fetch(`${ctx.baseUrl}/api/wishlist/${item.id}`, { method: "PATCH", headers: json, body: JSON.stringify({ status: "done" }) });
  assert.equal(patched.status, 200);
  assert.equal((await patched.json()).status, "done");

  const badPatch = await fetch(`${ctx.baseUrl}/api/wishlist/${item.id}`, { method: "PATCH", headers: json, body: JSON.stringify({ status: "nope" }) });
  assert.equal(badPatch.status, 400);

  const deleted = await fetch(`${ctx.baseUrl}/api/wishlist/${item.id}`, { method: "DELETE" });
  assert.deepEqual(await deleted.json(), { success: true });
  const after = await (await fetch(`${ctx.baseUrl}/api/wishlist`)).json();
  assert.ok(!after.some((i: { id: number }) => i.id === item.id));
});

test("unknown and invalid ids", async () => {
  const missing = await fetch(`${ctx.baseUrl}/api/wishlist/2147483000`, { method: "PATCH", headers: json, body: JSON.stringify({ title: "x" }) });
  assert.equal(missing.status, 404);
  const invalid = await fetch(`${ctx.baseUrl}/api/wishlist/abc`, { method: "DELETE" });
  assert.equal(invalid.status, 400);
});

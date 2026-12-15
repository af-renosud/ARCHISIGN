import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { inArray } from "drizzle-orm";
import { envelopes } from "@shared/schema";
import { registerEnvelopeDeletionRoutes } from "../envelopeDeletion";
import { storage } from "../../storage";
import { db } from "../../db";
import { startAreaApp, listRoutes, closeDbPool } from "./helpers/areaApp";

// Envelope soft-delete / restore area (moved out of server/routes.ts),
// against the development database. Envelopes created here are removed.

let ctx: Awaited<ReturnType<typeof startAreaApp>>;
const createdIds: number[] = [];
const json = { "content-type": "application/json" };

before(async () => { ctx = await startAreaApp(registerEnvelopeDeletionRoutes); });
after(async () => {
  if (createdIds.length > 0) await db.delete(envelopes).where(inArray(envelopes.id, createdIds));
  await ctx.close();
  await closeDbPool();
});

async function makeEnvelope() {
  const env = await storage.createEnvelope({
    subject: `Deletion area test ${Date.now()}`,
    externalRef: null,
    message: null,
    webhookUrl: null,
    originalPdfUrl: "/uploads/deletion-area-test.pdf",
    signedPdfUrl: null,
    totalPages: 1,
    status: "draft",
    gmailThreadId: null,
    origin: null,
  } as Parameters<typeof storage.createEnvelope>[0]);
  createdIds.push(env.id);
  return env;
}

test("registers distinct cancellation, deletion and restore routes", () => {
  assert.deepEqual(listRoutes(ctx.app), ["POST /api/envelopes/:id/cancel", "POST /api/envelopes/:id/soft-delete", "POST /api/envelopes/:id/restore"]);
});

test("soft-delete requires a reason", async () => {
  const env = await makeEnvelope();
  for (const body of [{}, { reason: "   " }, { reason: 42 }]) {
    const res = await fetch(`${ctx.baseUrl}/api/envelopes/${env.id}/soft-delete`, { method: "POST", headers: json, body: JSON.stringify(body) });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { message: "A reason for deletion is required" });
  }
  const [row] = await db.select().from(envelopes).where(inArray(envelopes.id, [env.id]));
  assert.equal(row.deletedAt, null);
});

test("soft-delete marks the envelope deleted and audits the trimmed reason; restore clears it", async () => {
  const env = await makeEnvelope();
  const del = await fetch(`${ctx.baseUrl}/api/envelopes/${env.id}/soft-delete`, {
    method: "POST", headers: json, body: JSON.stringify({ reason: "  duplicate upload  " }),
  });
  assert.equal(del.status, 200);
  const deleted = await del.json();
  assert.equal(deleted.id, env.id);
  assert.ok(deleted.deletedAt);
  assert.ok((await storage.getDeletedEnvelopes()).some((e) => e.id === env.id));

  const events = await storage.getAuditEvents(env.id);
  const audit = events.find((e) => e.eventType === "Envelope deleted");
  assert.ok(audit, "an 'Envelope deleted' audit event is written");
  assert.deepEqual(JSON.parse(audit.metadata || "{}"), { reason: "duplicate upload" });

  const restore = await fetch(`${ctx.baseUrl}/api/envelopes/${env.id}/restore`, { method: "POST" });
  assert.equal(restore.status, 200);
  assert.equal((await restore.json()).deletedAt, null);
  assert.ok(!(await storage.getDeletedEnvelopes()).some((e) => e.id === env.id));
});

test("unknown and invalid ids", async () => {
  const del = await fetch(`${ctx.baseUrl}/api/envelopes/2147483000/soft-delete`, { method: "POST", headers: json, body: JSON.stringify({ reason: "x" }) });
  assert.equal(del.status, 404);
  assert.deepEqual(await del.json(), { message: "Envelope not found" });
  const restore = await fetch(`${ctx.baseUrl}/api/envelopes/2147483000/restore`, { method: "POST" });
  assert.equal(restore.status, 404);
  assert.equal((await fetch(`${ctx.baseUrl}/api/envelopes/abc/restore`, { method: "POST" })).status, 400);
});

test("the 'Envelope deleted' audit event records the signed-in admin's email", async () => {
  // Same session shape as Google sign-in and the e2e bypass: email in req.user.claims.
  const signedIn = await startAreaApp((app) => {
    app.use((req, _res, next) => {
      (req as { user?: unknown }).user = { claims: { sub: "deletion-test-admin", email: "deletion-admin@archisign.test" } };
      next();
    });
    registerEnvelopeDeletionRoutes(app);
  });
  try {
    const env = await makeEnvelope();
    const del = await fetch(`${signedIn.baseUrl}/api/envelopes/${env.id}/soft-delete`, {
      method: "POST", headers: json, body: JSON.stringify({ reason: "wrong client" }),
    });
    assert.equal(del.status, 200);
    const audit = (await storage.getAuditEvents(env.id)).find((e) => e.eventType === "Envelope deleted");
    assert.ok(audit);
    assert.equal(audit.actorEmail, "deletion-admin@archisign.test");
  } finally {
    await signedIn.close();
  }
});

test("without a signed-in user the actor stays empty rather than invented", async () => {
  const env = await makeEnvelope();
  await fetch(`${ctx.baseUrl}/api/envelopes/${env.id}/soft-delete`, { method: "POST", headers: json, body: JSON.stringify({ reason: "x" }) });
  const audit = (await storage.getAuditEvents(env.id)).find((e) => e.eventType === "Envelope deleted");
  assert.ok(audit);
  assert.equal(audit.actorEmail, null);
});

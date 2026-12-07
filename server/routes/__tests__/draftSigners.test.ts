import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { inArray } from "drizzle-orm";
import { storage } from "../../storage";
import { db } from "../../db";
import { envelopes } from "@shared/schema";
import { placementReviewBlock } from "../../services/PlacementReviewService";

// Adding and removing signers on draft envelopes, against the real database.

process.env.E2E_AUTH_BYPASS = "1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";
process.env.ARCHISIGN_DISABLE_SCHEDULERS = "1";

let baseUrl = "";
let httpServer: ReturnType<typeof createServer>;
const createdEnvelopeIds: number[] = [];

before(async () => {
  const { registerRoutes } = await import("../../routes");
  const app = express();
  app.use(express.json());
  httpServer = createServer(app);
  await registerRoutes(httpServer, app);
  // Mirror the production error handler so thrown {status, code} errors map.
  app.use((err: any, _req: any, res: any, _next: any) => {
    const status = err.status || err.statusCode || 500;
    res.status(status).json(err.code ? { message: err.message, code: err.code } : { message: err.message });
  });
  await new Promise<void>((resolve) => {
    httpServer.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

after(async () => {
  if (createdEnvelopeIds.length > 0) {
    await db.delete(envelopes).where(inArray(envelopes.id, createdEnvelopeIds));
  }
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  const { pool } = await import("../../db");
  await pool.end().catch(() => {});
});

const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function makeEnvelope(opts: { origin?: string | null; status?: "draft" | "sent"; signers?: number } = {}) {
  const tag = unique();
  const env = await storage.createEnvelope({
    subject: `Draft signer test ${tag}`,
    externalRef: null,
    message: null,
    webhookUrl: null,
    originalPdfUrl: "/uploads/draft-signer-test.pdf",
    signedPdfUrl: null,
    totalPages: 2,
    status: opts.status ?? "draft",
    gmailThreadId: null,
    origin: opts.origin ?? null,
    signaturePlacementMode: "admin_placed",
    placementReviewState: opts.origin === "archidoc" ? "review_required" : "not_required",
  } as any);
  createdEnvelopeIds.push(env.id);
  const signers = [];
  for (let i = 0; i < (opts.signers ?? 1); i++) {
    signers.push(await storage.createSigner({
      envelopeId: env.id,
      email: `signer${i}-${tag}@example.com`,
      fullName: `Signer ${i}`,
      accessToken: `draft-signer-test-${tag}-${i}`,
    }));
  }
  return { env, signers, tag };
}

async function placeSignature(envelopeId: number, signerId: number) {
  const res = await fetch(`${baseUrl}/api/envelopes/${envelopeId}/annotations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ signerId, pageNumber: 1, xPos: 0.1, yPos: 0.1, type: "signature" }),
  });
  assert.equal(res.status, 200);
  return res.json();
}

function addSigner(envelopeId: number, body: unknown) {
  return fetch(`${baseUrl}/api/envelopes/${envelopeId}/signers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function removeSigner(envelopeId: number, signerId: number) {
  return fetch(`${baseUrl}/api/envelopes/${envelopeId}/signers/${signerId}`, { method: "DELETE" });
}

test("adds a signer to a draft with a fresh access token and an audit entry", async () => {
  const { env, signers, tag } = await makeEnvelope();
  const res = await addSigner(env.id, { fullName: "  New Person ", email: `new-${tag}@example.com` });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.fullName, "New Person");
  assert.equal(created.email, `new-${tag}@example.com`);
  assert.equal(created.signedAt, null);
  assert.ok(created.accessToken && created.accessToken !== signers[0].accessToken);

  const full = await storage.getEnvelope(env.id);
  assert.equal(full!.signers.length, 2);
  assert.ok(full!.auditEvents.some((e) => e.eventType === "Signer added"));
  // Non-ArchiDoc envelopes are not pushed into placement review.
  assert.equal(full!.placementReviewState, "not_required");
});

test("rejects invalid signer data", async () => {
  const { env } = await makeEnvelope();
  const res = await addSigner(env.id, { fullName: "", email: "not-an-email" });
  assert.equal(res.status, 400);
});

test("rejects a duplicate email (case-insensitive)", async () => {
  const { env, signers } = await makeEnvelope();
  const res = await addSigner(env.id, { fullName: "Dup", email: signers[0].email.toUpperCase() });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, "signer_duplicate_email");
  assert.equal((await storage.getSignersByEnvelope(env.id)).length, 1);
});

test("removes a signer and their placed fields, with an audit entry", async () => {
  const { env, signers } = await makeEnvelope({ signers: 2 });
  await placeSignature(env.id, signers[0].id);
  await placeSignature(env.id, signers[1].id);
  const res = await removeSigner(env.id, signers[1].id);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { success: true, removedFields: 1 });

  const remaining = await storage.getSignersByEnvelope(env.id);
  assert.deepEqual(remaining.map((s) => s.id), [signers[0].id]);
  const annotations = await storage.getAnnotationsByEnvelope(env.id);
  assert.ok(annotations.every((a) => a.signerId === signers[0].id));
  assert.equal(annotations.length, 1);
  const full = await storage.getEnvelope(env.id);
  const removed = full!.auditEvents.find((e) => e.eventType === "Signer removed");
  assert.ok(removed);
  assert.equal(JSON.parse(removed!.metadata!).removedFields, 1);
});

test("refuses to remove the last remaining signer", async () => {
  const { env, signers } = await makeEnvelope();
  const res = await removeSigner(env.id, signers[0].id);
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, "last_signer");
  assert.equal((await storage.getSignersByEnvelope(env.id)).length, 1);
});

test("removing a signer from another envelope returns 404", async () => {
  const a = await makeEnvelope({ signers: 2 });
  const b = await makeEnvelope({ signers: 2 });
  const res = await removeSigner(a.env.id, b.signers[0].id);
  assert.equal(res.status, 404);
  assert.equal((await storage.getSignersByEnvelope(b.env.id)).length, 2);
});

test("rejects adding or removing signers once the envelope is not a draft", async () => {
  const { env, signers, tag } = await makeEnvelope({ status: "sent", signers: 2 });
  const add = await addSigner(env.id, { fullName: "Late", email: `late-${tag}@example.com` });
  assert.equal(add.status, 409);
  assert.equal((await add.json()).code, "envelope_not_draft");
  const remove = await removeSigner(env.id, signers[1].id);
  assert.equal(remove.status, 409);
  assert.equal((await remove.json()).code, "envelope_not_draft");
  assert.equal((await storage.getSignersByEnvelope(env.id)).length, 2);
});

test("ArchiDoc: adding a signer invalidates approval and blocks send until their signature is placed", async () => {
  const { env, signers, tag } = await makeEnvelope({ origin: "archidoc" });
  await placeSignature(env.id, signers[0].id);
  const approve1 = await fetch(`${baseUrl}/api/envelopes/${env.id}/placement-review/approve`, { method: "POST" });
  assert.equal(approve1.status, 200);
  assert.equal(placementReviewBlock((await storage.getEnvelope(env.id))!), null);

  const add = await addSigner(env.id, { fullName: "Added", email: `added-${tag}@example.com` });
  assert.equal(add.status, 201);
  const added = await add.json();

  const afterAdd = (await storage.getEnvelope(env.id))!;
  assert.equal(afterAdd.placementReviewState, "review_required");
  assert.equal(afterAdd.placementApprovedRevision, null);
  assert.ok(afterAdd.auditEvents.some((e) => e.eventType === "Signature placement approval invalidated"));
  assert.ok(placementReviewBlock(afterAdd));

  const send = await fetch(`${baseUrl}/api/envelopes/${env.id}/send`, { method: "POST" });
  assert.equal(send.status, 409);
  assert.equal((await send.json()).code, "placement_review_required");

  // Approval requires a placed signature for the newly added signer.
  const approve2 = await fetch(`${baseUrl}/api/envelopes/${env.id}/placement-review/approve`, { method: "POST" });
  assert.equal(approve2.status, 409);
  const body = await approve2.json();
  assert.equal(body.code, "placement_incomplete");

  await placeSignature(env.id, added.id);
  const approve3 = await fetch(`${baseUrl}/api/envelopes/${env.id}/placement-review/approve`, { method: "POST" });
  assert.equal(approve3.status, 200);
  assert.equal(placementReviewBlock((await storage.getEnvelope(env.id))!), null);
});

test("ArchiDoc: removing a signer invalidates the previous approval", async () => {
  const { env, signers } = await makeEnvelope({ origin: "archidoc", signers: 2 });
  await placeSignature(env.id, signers[0].id);
  await placeSignature(env.id, signers[1].id);
  const approve = await fetch(`${baseUrl}/api/envelopes/${env.id}/placement-review/approve`, { method: "POST" });
  assert.equal(approve.status, 200);
  const before = (await storage.getEnvelope(env.id))!;

  const res = await removeSigner(env.id, signers[1].id);
  assert.equal(res.status, 200);
  const afterRemove = (await storage.getEnvelope(env.id))!;
  assert.equal(afterRemove.placementReviewState, "review_required");
  assert.equal(afterRemove.placementRevision, before.placementRevision + 1);
  assert.equal(afterRemove.placementApprovedRevision, null);
  assert.ok(placementReviewBlock(afterRemove));
});

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { inArray } from "drizzle-orm";
import { envelopes } from "@shared/schema";
import { registerFieldPlacementRoutes } from "../fieldPlacements";
import { storage } from "../../storage";
import { db } from "../../db";
import { startAreaApp, listRoutes, closeDbPool } from "./helpers/areaApp";

// Field placement and placement review area (moved out of server/routes.ts),
// against the development database. Envelopes created here are removed.

let ctx: Awaited<ReturnType<typeof startAreaApp>>;
const createdIds: number[] = [];
const json = { "content-type": "application/json" };
const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

before(async () => { ctx = await startAreaApp(registerFieldPlacementRoutes); });
after(async () => {
  if (createdIds.length > 0) await db.delete(envelopes).where(inArray(envelopes.id, createdIds));
  await ctx.close();
  await closeDbPool();
});

async function makeEnvelope(opts: { origin?: string | null; status?: "draft" | "sent"; pdfUrl?: string } = {}) {
  const tag = unique();
  const env = await storage.createEnvelope({
    subject: `Field placement area test ${tag}`,
    externalRef: null,
    message: null,
    webhookUrl: null,
    originalPdfUrl: opts.pdfUrl ?? "/uploads/field-placement-area-test.pdf",
    signedPdfUrl: null,
    totalPages: 2,
    status: opts.status ?? "draft",
    gmailThreadId: null,
    origin: opts.origin ?? null,
    signaturePlacementMode: "admin_placed",
    placementReviewState: opts.origin === "archidoc" ? "review_required" : "not_required",
  } as Parameters<typeof storage.createEnvelope>[0]);
  createdIds.push(env.id);
  const signer = await storage.createSigner({
    envelopeId: env.id, email: `fp-${tag}@example.com`, fullName: "Field Placement Signer", accessToken: `fp-area-${tag}`,
  });
  return { env, signer };
}

const post = (path: string, body: unknown) =>
  fetch(`${ctx.baseUrl}${path}`, { method: "POST", headers: json, body: JSON.stringify(body) });
const put = (path: string, body: unknown) =>
  fetch(`${ctx.baseUrl}${path}`, { method: "PUT", headers: json, body: JSON.stringify(body) });

test("registers the same field-placement routes in the same order", () => {
  assert.deepEqual(listRoutes(ctx.app), [
    "GET /api/envelopes/:id/annotations",
    "POST /api/envelopes/:id/annotations",
    "POST /api/envelopes/:id/annotations/auto-initials",
    "PUT /api/envelopes/:id/annotations/:annotationId",
    "DELETE /api/envelopes/:id/annotations/:annotationId",
    "POST /api/envelopes/:id/placement-review/approve",
    "POST /api/envelopes/:id/placement-review/request",
  ]);
});

test("adds, lists, moves and removes a field on a draft", async () => {
  const { env, signer } = await makeEnvelope();
  const created = await post(`/api/envelopes/${env.id}/annotations`, { signerId: signer.id, pageNumber: 1, xPos: 0.1, yPos: 0.1, type: "signature" });
  assert.equal(created.status, 200);
  const field = await created.json();
  assert.equal(field.type, "signature");
  assert.equal(field.placed, true);

  const list = await (await fetch(`${ctx.baseUrl}/api/envelopes/${env.id}/annotations`)).json();
  assert.deepEqual(list.map((a: { id: number }) => a.id), [field.id]);

  const moved = await put(`/api/envelopes/${env.id}/annotations/${field.id}`, { xPos: 0.5, pageNumber: 2 });
  assert.equal(moved.status, 200);
  const movedField = await moved.json();
  assert.equal(movedField.xPos, 0.5);
  assert.equal(movedField.pageNumber, 2);

  const removed = await fetch(`${ctx.baseUrl}/api/envelopes/${env.id}/annotations/${field.id}`, { method: "DELETE" });
  assert.deepEqual(await removed.json(), { success: true });
  assert.deepEqual(await storage.getAnnotationsByEnvelope(env.id), []);
});

test("rejects invalid fields", async () => {
  const { env, signer } = await makeEnvelope();
  const other = await makeEnvelope();
  const base = { signerId: signer.id, pageNumber: 1, xPos: 0.1, yPos: 0.1, type: "signature" };
  const cases: Array<[unknown, string]> = [
    [{ ...base, xPos: 2 }, "Invalid annotation data"],
    [{ ...base, type: "text" }, "Invalid annotation data"],
    [{ ...base, value: "x" }, "Invalid annotation data"],
    [{ ...base, signerId: other.signer.id }, "Signer does not belong to this envelope"],
    [{ ...base, pageNumber: 3 }, "Page number exceeds document pages"],
    [{ ...base, xPos: 0.9 }, "Annotation must fit entirely within the document page"],
  ];
  for (const [body, message] of cases) {
    const res = await post(`/api/envelopes/${env.id}/annotations`, body);
    assert.equal(res.status, 400, message);
    assert.equal((await res.json()).message, message);
  }
  const field = await (await post(`/api/envelopes/${env.id}/annotations`, base)).json();
  const valueOnSignature = await put(`/api/envelopes/${env.id}/annotations/${field.id}`, { value: "x" });
  assert.equal(valueOnSignature.status, 400);
  assert.equal((await put(`/api/envelopes/${env.id}/annotations/abc`, { xPos: 0.2 })).status, 400);
  assert.equal((await put(`/api/envelopes/${env.id}/annotations/2147483000`, { xPos: 0.2 })).status, 404);
  assert.equal((await fetch(`${ctx.baseUrl}/api/envelopes/2147483000/annotations`)).status, 404);
});

test("fields cannot change once the envelope is sent", async () => {
  const { env, signer } = await makeEnvelope({ status: "sent" });
  const res = await post(`/api/envelopes/${env.id}/annotations`, { signerId: signer.id, pageNumber: 1, xPos: 0.1, yPos: 0.1, type: "signature" });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).message, "Can only place fields on draft envelopes");
});

test("auto-initials refuses an externally hosted PDF without writing anything", async () => {
  const { env } = await makeEnvelope({ pdfUrl: "https://example.com/external.pdf" });
  const res = await post(`/api/envelopes/${env.id}/annotations/auto-initials`, {});
  assert.equal(res.status, 422);
  assert.deepEqual(await storage.getAnnotationsByEnvelope(env.id), []);
  assert.ok(!(await storage.getAuditEvents(env.id)).some((e) => e.eventType === "Footer initials auto-placed"));
});

test("placement review applies only to ArchiDoc envelopes", async () => {
  const { env } = await makeEnvelope();
  const res = await post(`/api/envelopes/${env.id}/placement-review/approve`, {});
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "placement_review_not_required");
});

test("ArchiDoc placement: approval needs a signature per signer; a later edit invalidates it", async () => {
  const { env, signer } = await makeEnvelope({ origin: "archidoc" });
  const incomplete = await post(`/api/envelopes/${env.id}/placement-review/approve`, {});
  assert.equal(incomplete.status, 409);

  const field = await (await post(`/api/envelopes/${env.id}/annotations`, { signerId: signer.id, pageNumber: 2, xPos: 0.1, yPos: 0.1, type: "signature" })).json();
  const approved = await post(`/api/envelopes/${env.id}/placement-review/approve`, {});
  assert.equal(approved.status, 200);
  assert.equal((await approved.json()).placementReviewState, "approved");
  assert.ok((await storage.getAuditEvents(env.id)).some((e) => e.eventType === "Signature placement approved"));

  await put(`/api/envelopes/${env.id}/annotations/${field.id}`, { yPos: 0.2 });
  const afterEdit = await storage.getEnvelope(env.id);
  assert.equal(afterEdit?.placementReviewState, "review_required");
  assert.ok((await storage.getAuditEvents(env.id)).some((e) => e.eventType === "Signature placement approval invalidated"));

  await post(`/api/envelopes/${env.id}/placement-review/approve`, {});
  const requested = await post(`/api/envelopes/${env.id}/placement-review/request`, {});
  assert.equal(requested.status, 200);
  assert.equal((await requested.json()).placementReviewState, "review_required");
});

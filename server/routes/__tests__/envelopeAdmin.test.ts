import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { inArray } from "drizzle-orm";
import { envelopes } from "@shared/schema";
import { registerEnvelopeAdminRoutes } from "../envelopeAdmin";
import { storage } from "../../storage";
import { db } from "../../db";
import { startAreaApp, listRoutes, closeDbPool } from "./helpers/areaApp";

// Admin envelope area (moved out of server/routes.ts), against the
// development database. Only paths that send no email are exercised here;
// signer changes, continuation, resend and sending have their own suites.
// Envelopes created here are removed.

let ctx: Awaited<ReturnType<typeof startAreaApp>>;
const createdIds: number[] = [];
const json = { "content-type": "application/json" };
const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

before(async () => { ctx = await startAreaApp(registerEnvelopeAdminRoutes); });
after(async () => {
  if (createdIds.length > 0) await db.delete(envelopes).where(inArray(envelopes.id, createdIds));
  await ctx.close();
  await closeDbPool();
});

async function makeEnvelope(opts: { status?: "draft" | "sent"; pdfUrl?: string | null; origin?: string | null } = {}) {
  const env = await storage.createEnvelope({
    subject: `Envelope admin area test ${unique()}`,
    externalRef: null,
    message: null,
    webhookUrl: null,
    originalPdfUrl: opts.pdfUrl === undefined ? "/uploads/envelope-admin-area-test.pdf" : opts.pdfUrl,
    signedPdfUrl: null,
    totalPages: 1,
    status: opts.status ?? "draft",
    gmailThreadId: null,
    origin: opts.origin ?? null,
    signaturePlacementMode: "admin_placed",
    placementReviewState: opts.origin === "archidoc" ? "review_required" : "not_required",
  } as Parameters<typeof storage.createEnvelope>[0]);
  createdIds.push(env.id);
  return env;
}

const send = (method: string, path: string, body?: unknown) =>
  fetch(`${ctx.baseUrl}${path}`, { method, headers: json, body: body === undefined ? undefined : JSON.stringify(body) });

test("registers the same envelope admin routes in the same order, field placement routes included", () => {
  assert.deepEqual(listRoutes(ctx.app), [
    "GET /api/envelopes",
    "GET /api/envelopes/deleted",
    "GET /api/envelopes/:id",
    "PATCH /api/envelopes/:id",
    "POST /api/envelopes/:id/signers",
    "DELETE /api/envelopes/:id/signers/:signerId",
    "POST /api/envelopes/:id/continue",
    "GET /api/envelopes/:id/lineage",
    "POST /api/envelopes",
    "GET /api/envelopes/:id/annotations",
    "POST /api/envelopes/:id/annotations",
    "POST /api/envelopes/:id/annotations/auto-initials",
    "PUT /api/envelopes/:id/annotations/:annotationId",
    "DELETE /api/envelopes/:id/annotations/:annotationId",
    "POST /api/envelopes/:id/placement-review/approve",
    "POST /api/envelopes/:id/placement-review/request",
    "POST /api/envelopes/:id/send",
    "POST /api/envelopes/:id/resend",
    "POST /api/envelopes/:id/reply",
  ]);
});

test("lists and reads envelopes; soft-deleted ones move to the deleted list", async () => {
  const env = await makeEnvelope();
  const deleted = await makeEnvelope();
  await storage.softDeleteEnvelope(deleted.id);

  const list = await (await fetch(`${ctx.baseUrl}/api/envelopes`)).json();
  assert.ok(list.some((e: { id: number }) => e.id === env.id));
  assert.ok(!list.some((e: { id: number }) => e.id === deleted.id));
  const deletedList = await (await fetch(`${ctx.baseUrl}/api/envelopes/deleted`)).json();
  assert.ok(deletedList.some((e: { id: number }) => e.id === deleted.id));

  const one = await fetch(`${ctx.baseUrl}/api/envelopes/${env.id}`);
  assert.equal(one.status, 200);
  assert.equal((await one.json()).subject, env.subject);
  assert.equal((await fetch(`${ctx.baseUrl}/api/envelopes/2147483000`)).status, 404);
  assert.equal((await fetch(`${ctx.baseUrl}/api/envelopes/abc`)).status, 400);
});

test("editing the placement mode: validation, draft-only, and the change is saved", async () => {
  const env = await makeEnvelope();
  const bad = await send("PATCH", `/api/envelopes/${env.id}`, { signaturePlacementMode: "anywhere" });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).message, "Invalid update");

  const ok = await send("PATCH", `/api/envelopes/${env.id}`, { signaturePlacementMode: "fixed_bottom_centre" });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).signaturePlacementMode, "fixed_bottom_centre");

  const sent = await makeEnvelope({ status: "sent" });
  const locked = await send("PATCH", `/api/envelopes/${sent.id}`, { signaturePlacementMode: "fixed_bottom_centre" });
  assert.equal(locked.status, 409);
  assert.equal((await send("PATCH", "/api/envelopes/2147483000", {})).status, 404);
});

test("changing the placement mode of an ArchiDoc draft cancels its approval", async () => {
  const env = await makeEnvelope({ origin: "archidoc" });
  await storage.updateEnvelope(env.id, { placementReviewState: "approved" });
  const res = await send("PATCH", `/api/envelopes/${env.id}`, { signaturePlacementMode: "fixed_bottom_centre" });
  assert.equal(res.status, 200);
  assert.equal((await storage.getEnvelope(env.id))?.placementReviewState, "review_required");
});

test("creating an envelope requires a PDF", async () => {
  const res = await send("POST", "/api/envelopes", { subject: "No PDF" });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).message, "A PDF document is required");
});

test("send rejects bad input and envelopes that are not drafts", async () => {
  const env = await makeEnvelope({ status: "sent" });
  const bad = await send("POST", `/api/envelopes/${env.id}/send`, { message: 42 });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).message, "Invalid send data");
  const already = await send("POST", `/api/envelopes/${env.id}/send`, {});
  assert.equal(already.status, 400);
  assert.equal((await already.json()).message, "Envelope already sent");
  assert.equal((await send("POST", "/api/envelopes/2147483000/send", {})).status, 404);
});

test("reply refuses missing messages, unknown, PDF-less and draft envelopes", async () => {
  const sent = await makeEnvelope({ status: "sent" });
  assert.equal((await send("POST", `/api/envelopes/${sent.id}/reply`, {})).status, 400);
  assert.equal((await send("POST", "/api/envelopes/2147483000/reply", { message: "hi" })).status, 404);

  const noPdf = await makeEnvelope({ status: "sent", pdfUrl: null });
  const pdfMissing = await send("POST", `/api/envelopes/${noPdf.id}/reply`, { message: "hi" });
  assert.equal(pdfMissing.status, 409);
  assert.equal((await pdfMissing.json()).code, "pdf_missing");

  const draft = await makeEnvelope();
  const initial = await send("POST", `/api/envelopes/${draft.id}/reply`, { message: "hi" });
  assert.equal(initial.status, 409);
  assert.equal((await initial.json()).code, "initial_send_required");
  assert.deepEqual(await storage.getCommunicationLogs(draft.id), []);
});

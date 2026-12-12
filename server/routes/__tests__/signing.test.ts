import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { inArray } from "drizzle-orm";
import { envelopes } from "@shared/schema";
import { registerSigningRoutes } from "../signing";
import { storage } from "../../storage";
import { db } from "../../db";
import { startAreaApp, listRoutes, closeDbPool } from "./helpers/areaApp";

// Signer-token routes part 2 plus the admin certificate download (moved out of
// server/routes.ts), against the development database. Successful initials,
// signing and questions are covered by recipientSigningFlow and the browser
// suite; this file checks the route list and every refusal path, none of
// which sends email or stamps a PDF. Envelopes created here are removed.

let ctx: Awaited<ReturnType<typeof startAreaApp>>;
const createdIds: number[] = [];
const json = { "content-type": "application/json" };
const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

before(async () => { ctx = await startAreaApp(registerSigningRoutes); });
after(async () => {
  if (createdIds.length > 0) await db.delete(envelopes).where(inArray(envelopes.id, createdIds));
  await ctx.close();
  await closeDbPool();
});

async function makeSigner(opts: { status?: "draft" | "sent" | "completed"; verified?: boolean; signed?: boolean } = {}) {
  const tag = unique();
  const env = await storage.createEnvelope({
    subject: `Signing area test ${tag}`,
    externalRef: null,
    message: null,
    webhookUrl: null,
    originalPdfUrl: "/uploads/signing-area-test-missing.pdf",
    signedPdfUrl: null,
    totalPages: 2,
    status: opts.status ?? "sent",
    gmailThreadId: null,
    origin: null,
    signaturePlacementMode: "admin_placed",
  } as Parameters<typeof storage.createEnvelope>[0]);
  createdIds.push(env.id);
  const token = `sg-area-${tag}`;
  const signer = await storage.createSigner({
    envelopeId: env.id, email: `sg-${tag}@example.com`, fullName: "Signing Area Person", accessToken: token,
  });
  if (opts.verified ?? true) await storage.updateSigner(signer.id, { otpVerified: true });
  if (opts.signed) await storage.updateSigner(signer.id, { signedAt: new Date() });
  return { env, signer, token };
}

const post = (path: string, body: unknown) =>
  fetch(`${ctx.baseUrl}${path}`, { method: "POST", headers: json, body: JSON.stringify(body) });
const get = (path: string) => fetch(`${ctx.baseUrl}${path}`);

test("registers the same signing routes in the same order", () => {
  assert.deepEqual(listRoutes(ctx.app), [
    "POST /api/sign/:token/initial",
    "POST /api/sign/:token/query",
    "POST /api/sign/:token/sign",
    "GET /api/envelopes/:id/certificate.pdf",
    "GET /api/sign/:token/download",
  ]);
});

test("unknown links are refused", async () => {
  for (const res of [
    await post("/api/sign/no-such-token/initial", { pageNumber: 1 }),
    await post("/api/sign/no-such-token/query", { message: "hi" }),
    await post("/api/sign/no-such-token/sign", {}),
    await get("/api/sign/no-such-token/download"),
  ]) {
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { message: "Invalid link" });
  }
});

test("unverified signers cannot initial, ask, sign or download", async () => {
  const { token } = await makeSigner({ verified: false });
  for (const res of [
    await post(`/api/sign/${token}/initial`, { pageNumber: 1 }),
    await post(`/api/sign/${token}/query`, { message: "hi" }),
    await post(`/api/sign/${token}/sign`, {}),
    await get(`/api/sign/${token}/download`),
  ]) {
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { message: "Not verified" });
  }
});

test("initials: page must be valid and the envelope open for signing", async () => {
  const { token } = await makeSigner();
  for (const pageNumber of [undefined, 0, 3, 1.5, "1"]) {
    const res = await post(`/api/sign/${token}/initial`, { pageNumber });
    assert.equal(res.status, 400, String(pageNumber));
    assert.equal((await res.json()).message, "Page number is required");
  }
  const draft = await makeSigner({ status: "draft" });
  const closed = await post(`/api/sign/${draft.token}/initial`, { pageNumber: 1 });
  assert.equal(closed.status, 409);
  assert.equal((await closed.json()).message, "This document is not available for signing.");
});

test("a signer who has signed cannot initial or sign again", async () => {
  const { token } = await makeSigner({ signed: true });
  for (const res of [await post(`/api/sign/${token}/initial`, { pageNumber: 1 }), await post(`/api/sign/${token}/sign`, {})]) {
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { message: "Already signed" });
  }
});

test("signing refuses closed envelopes; questions need a message", async () => {
  const draft = await makeSigner({ status: "draft" });
  const closed = await post(`/api/sign/${draft.token}/sign`, {});
  assert.equal(closed.status, 409);

  const { env, token } = await makeSigner();
  const empty = await post(`/api/sign/${token}/query`, {});
  assert.equal(empty.status, 400);
  assert.deepEqual(await empty.json(), { message: "Message is required" });
  assert.deepEqual(await storage.getCommunicationLogs(env.id), []);
});

test("download needs a completed signature", async () => {
  const { token } = await makeSigner();
  const res = await get(`/api/sign/${token}/download`);
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { message: "Document not yet signed" });
});

test("certificate: invalid id, unknown envelope, and not yet fully signed", async () => {
  assert.equal((await get("/api/envelopes/abc/certificate.pdf")).status, 400);
  assert.equal((await get("/api/envelopes/2147483000/certificate.pdf")).status, 404);
  const { env } = await makeSigner();
  const pending = await get(`/api/envelopes/${env.id}/certificate.pdf`);
  assert.equal(pending.status, 409);
  assert.equal((await pending.json()).message, "Certificate is only available once all signers have signed");
});

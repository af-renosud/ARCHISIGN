import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { inArray } from "drizzle-orm";
import { envelopes } from "@shared/schema";
import { registerSignerAccessRoutes } from "../signerAccess";
import { storage } from "../../storage";
import { db } from "../../db";
import { hashOtp } from "../../services/SecurityService";
import { startAreaApp, listRoutes, closeDbPool } from "./helpers/areaApp";

// Signer-token routes part 1 (moved out of server/routes.ts), against the
// development database. The code-request success path sends email, so only
// its refusal paths are exercised here. Envelopes created here are removed.

let ctx: Awaited<ReturnType<typeof startAreaApp>>;
const createdIds: number[] = [];
const json = { "content-type": "application/json" };
const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

before(async () => { ctx = await startAreaApp(registerSignerAccessRoutes); });
after(async () => {
  if (createdIds.length > 0) await db.delete(envelopes).where(inArray(envelopes.id, createdIds));
  await ctx.close();
  await closeDbPool();
});

async function makeSigner(opts: { status?: "draft" | "sent"; pdfUrl?: string | null } = {}) {
  const tag = unique();
  const env = await storage.createEnvelope({
    subject: `Signer access area test ${tag}`,
    externalRef: null,
    message: null,
    webhookUrl: null,
    originalPdfUrl: opts.pdfUrl === undefined ? "/uploads/signer-access-area-test-missing.pdf" : opts.pdfUrl,
    signedPdfUrl: null,
    totalPages: 2,
    status: opts.status ?? "sent",
    gmailThreadId: null,
    origin: null,
    signaturePlacementMode: "admin_placed",
  } as Parameters<typeof storage.createEnvelope>[0]);
  createdIds.push(env.id);
  const token = `sa-area-${tag}`;
  const signer = await storage.createSigner({
    envelopeId: env.id, email: `sa-${tag}@example.com`, fullName: "Signer Access Person", accessToken: token,
  });
  return { env, signer, token };
}

const post = (path: string, body: unknown) =>
  fetch(`${ctx.baseUrl}${path}`, { method: "POST", headers: json, body: JSON.stringify(body) });
const get = (path: string) => fetch(`${ctx.baseUrl}${path}`);

test("registers the same signer access routes in the same order", () => {
  assert.deepEqual(listRoutes(ctx.app), [
    "GET /api/sign/:token/info",
    "POST /api/sign/:token/request-otp",
    "POST /api/sign/:token/verify-otp",
    "GET /api/sign/:token/document",
    "GET /api/sign/:token/original-pdf",
    "GET /api/sign/:token/review-pdf",
  ]);
});

test("unknown links are refused on every route", async () => {
  const bad = "no-such-token";
  for (const res of [
    await get(`/api/sign/${bad}/info`),
    await post(`/api/sign/${bad}/request-otp`, {}),
    await post(`/api/sign/${bad}/verify-otp`, { code: "123456" }),
    await get(`/api/sign/${bad}/document`),
    await get(`/api/sign/${bad}/original-pdf`),
    await get(`/api/sign/${bad}/review-pdf`),
  ]) {
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { message: "Invalid link" });
  }
});

test("link info shows who is signing and their progress", async () => {
  const { env, signer, token } = await makeSigner();
  const res = await get(`/api/sign/${token}/info`);
  assert.deepEqual(await res.json(), {
    signerName: signer.fullName,
    signerEmail: signer.email,
    envelopeSubject: env.subject,
    verified: false,
    signed: false,
  });
});

test("a new code cannot be requested within a minute of the last one", async () => {
  const { signer, token } = await makeSigner();
  await storage.updateSigner(signer.id, { otpIssuedAt: new Date() });
  const res = await post(`/api/sign/${token}/request-otp`, {});
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get("retry-after")) > 0);
  assert.ok(!(await storage.getAuditEvents(signer.envelopeId)).some((e) => e.eventType === "OTP requested"));
});

test("documents stay locked until the signer is verified", async () => {
  const { token } = await makeSigner();
  for (const path of ["document", "original-pdf", "review-pdf"]) {
    const res = await get(`/api/sign/${token}/${path}`);
    assert.equal(res.status, 403, path);
    assert.deepEqual(await res.json(), { message: "Not verified" });
  }
});

test("code checks: missing, not requested, expired, wrong, too many attempts", async () => {
  const { signer, token } = await makeSigner();
  assert.equal((await post(`/api/sign/${token}/verify-otp`, {})).status, 400);
  const none = await post(`/api/sign/${token}/verify-otp`, { code: "123456" });
  assert.equal((await none.json()).message, "No OTP requested. Please request a new code.");

  await storage.updateSigner(signer.id, { otpCode: hashOtp("123456"), otpExpiresAt: new Date(Date.now() - 1000), otpAttempts: 0 });
  const expired = await post(`/api/sign/${token}/verify-otp`, { code: "123456" });
  assert.equal((await expired.json()).message, "Code has expired. Please request a new one.");

  await storage.updateSigner(signer.id, { otpExpiresAt: new Date(Date.now() + 600_000) });
  const wrong = await post(`/api/sign/${token}/verify-otp`, { code: "000000" });
  assert.equal(wrong.status, 400);
  assert.equal((await wrong.json()).attemptsRemaining, 4);
  for (let i = 0; i < 3; i++) await post(`/api/sign/${token}/verify-otp`, { code: "000000" });
  const locked = await post(`/api/sign/${token}/verify-otp`, { code: "000000" });
  assert.equal(locked.status, 429);
  assert.equal((await storage.getSignerByToken(token))?.otpVerified, false);
});

test("a correct code verifies the signer, marks the envelope viewed and opens the document", async () => {
  const { env, signer, token } = await makeSigner();
  await storage.updateSigner(signer.id, { otpCode: hashOtp("654321"), otpExpiresAt: new Date(Date.now() + 600_000), otpAttempts: 0 });
  const ok = await post(`/api/sign/${token}/verify-otp`, { code: "654321" });
  assert.deepEqual(await ok.json(), { success: true });

  const after = await storage.getSignerByToken(token);
  assert.equal(after?.otpVerified, true);
  assert.equal(after?.otpCode, null);
  assert.equal((await storage.getEnvelope(env.id))?.status, "viewed");
  assert.ok((await storage.getAuditEvents(env.id)).some((e) => e.eventType === "Identity verified via OTP"));

  const doc = await (await get(`/api/sign/${token}/document`)).json();
  assert.equal(doc.envelope.id, env.id);
  assert.equal(doc.envelope.originalPdfUrl, `/api/sign/${token}/original-pdf`);
  assert.equal(doc.envelope.signedPdfUrl, null);
  assert.equal(doc.signer.authenticationId, null);
  assert.deepEqual(doc.placedFields, []);
  assert.deepEqual(doc.signerProgress, { signed: 0, total: 1 });
  assert.equal(doc.allSignersSigned, false);

  // The stored file does not exist, so both PDF routes answer 404.
  assert.equal((await get(`/api/sign/${token}/original-pdf`)).status, 404);
  assert.equal((await get(`/api/sign/${token}/review-pdf`)).status, 404);
});

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { envelopes, type Envelope } from "@shared/schema";
import { storage } from "../../storage";
import { db } from "../../db";
import { startAreaApp, closeDbPool } from "./helpers/areaApp";
import { buildCancelHandler } from "../cancelEnvelope";
import { registerSignerAccessRoutes } from "../signerAccess";
import { registerSigningRoutes } from "../signing";
import { registerEnvelopeAdminRoutes } from "../envelopeAdmin";
import { duringEnvelopeActivity } from "../../services/EnvelopeActivity";
import type { EmitOptions } from "../../services/EventDispatcher";

let app: Awaited<ReturnType<typeof startAreaApp>>;
const ids: number[] = [];
const events: EmitOptions[] = [];
const actor = "admin@example.test";
const reason = "Superseded document";
const valid = { reason: ` ${reason} `, confirmed: true };
before(async () => {
  app = await startAreaApp(router => {
    router.use((req, _res, next) => {
      if (req.headers["x-test-admin"]) req.user = { claims: { email: actor } };
      next();
    });
    router.post("/api/envelopes/:id/cancel", buildCancelHandler(async opts => {
      events.push(opts);
      if (opts.envelope.externalRef === "fail") throw new Error("simulated provider error");
      return { eventId: randomUUID(), deliveryId: 1, delivered: true, attempts: 1, finalState: "succeeded" };
    }));
    registerEnvelopeAdminRoutes(router);
    registerSignerAccessRoutes(router);
    registerSigningRoutes(router);
  });
});
after(async () => {
  await app.close();
  if (ids.length) await db.delete(envelopes).where(inArray(envelopes.id, ids));
  await closeDbPool();
});
async function seed(status: Envelope["status"] = "sent", partner?: string) {
  const env = await storage.createEnvelope({ status, subject: "Cancellation test", originalPdfUrl: "/uploads/test.pdf",
    externalRef: partner ?? null, origin: partner ? "archidoc" : null,
    webhookUrl: partner ? "https://partner.example.test/events" : null });
  ids.push(env.id);
  const signer = await storage.createSigner({ envelopeId: env.id, email: "recipient@example.test", fullName: "Test Recipient",
    accessToken: randomUUID(), otpVerified: true, otpCode: "unused", otpExpiresAt: new Date(Date.now() + 60000) });
  return { id: env.id, signer };
}
function post(path: string, body: unknown, admin = true) {
  return fetch(app.baseUrl + path, { method: "POST", headers: { "content-type": "application/json", ...(admin ? { "x-test-admin": "yes" } : {}) }, body: JSON.stringify(body) });
}
const cancel = (id: number) => post(`/api/envelopes/${id}/cancel`, valid);

test("cancellation requires an authenticated actor, explicit confirmation and trimmed reason; no silent override", async () => {
  const { id } = await seed();
  const path = `/api/envelopes/${id}/cancel`;
  assert.equal((await post(path, valid, false)).status, 403);
  for (const body of [{ reason }, { ...valid, reason: " " }, { ...valid, reason: "x".repeat(501) }, { ...valid, silent: true }]) {
    assert.equal((await post(path, body)).status, 400);
  }
  assert.equal((await storage.getEnvelope(id))?.status, "sent");
  assert.equal((await storage.getAuditEvents(id)).length, 0);
});

test("cancel once, keep partial evidence, block every recipient endpoint and stale writes even after restore", async () => {
  const { id, signer } = await seed("viewed");
  const signed = await storage.createSigner({ envelopeId: id, fullName: "Previous", email: "prior@example.test", accessToken: randomUUID(), signedAt: new Date(1000) });
  const results = await Promise.all([cancel(id), cancel(id)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal((await results.find(r => r.ok)!.json()).notification, "not_required");
  await storage.softDeleteEnvelope(id);
  await storage.restoreEnvelope(id);
  assert.equal(await storage.updateEnvelope(id, { status: "sent" }), undefined);
  assert.equal(await storage.updateSigner(signer.id, { otpVerified: true }), undefined);
  assert.equal(await storage.atomicClaimResendDelivery(signer.id, randomUUID()), undefined);
  assert.equal(await storage.atomicClaimSign(signer.id), undefined);
  const env = await storage.getEnvelope(id);
  assert.equal(env?.status, "void");
  assert.equal(env.originalPdfUrl, "/uploads/test.pdf");
  assert.equal(env.declineReason, reason);
  assert.equal(env.signers.find(s => s.id === signed.id)?.signedAt?.getTime(), 1000);
  assert.ok(env.signers.every(s => !s.otpCode && !s.otpExpiresAt && !s.otpVerified));
  assert.equal(env.auditEvents.length, 1);
  const audit = env.auditEvents[0];
  assert.equal(audit.actorEmail, actor);
  assert.equal(audit.eventType, "Envelope cancelled");
  assert.ok(audit.timestamp);
  assert.equal(JSON.parse(audit.metadata!).reason, reason);
  for (const token of [signer.accessToken, signed.accessToken, env.signers[0].accessToken]) {
    const path = `/api/sign/${token}/`;
    for (const op of ["info", "document", "original-pdf", "review-pdf", "download"]) {
      assert.equal((await fetch(app.baseUrl + path + op)).status, 410, op);
    }
    for (const op of ["request-otp", "verify-otp", "initial", "query", "sign"]) {
      assert.equal((await post(path + op, {})).status, 410, op);
    }
  }
  for (const op of ["reply", "resend", "send"]) {
    const r = await post(`/api/envelopes/${id}/${op}`, { message: "test" });
    assert.ok([400, 409].includes(r.status));
  }
  assert.equal((await storage.getAuditEvents(id)).length, 1);
});

test("partner receives one canonical admin decline; failure leaves access revoked", async () => {
  for (const reference of ["ok", "fail"]) {
    const { id } = await seed("queried", reference);
    const res = await cancel(id);
    assert.equal((await res.json()).notification, reference === "ok" ? "delivered" : "failed");
    assert.equal((await cancel(id)).status, 409);
    const calls = events.filter(e => e.envelope.id === id);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].tenantKey, "archidoc");
    assert.deepEqual(calls[0].eventData, { event: "envelope.declined", declinedBy: "archisign_admin",
      declinedAt: calls[0].occurredAt!.toISOString(), declineReason: reason });
    assert.equal((await storage.getEnvelope(id))?.status, "void");
  }
});

test("draft, deleted, terminal and fully signed envelopes are protected", async () => {
  for (const state of ["draft", "signed", "expired", "declined", "void"] as const) {
    const { id } = await seed(state);
    assert.equal((await cancel(id)).status, 409);
    assert.equal((await storage.getEnvelope(id))?.status, state);
  }
  const { id, signer } = await seed();
  await storage.softDeleteEnvelope(id);
  assert.equal((await cancel(id)).status, 409);
  await storage.restoreEnvelope(id);
  await storage.atomicClaimSign(signer.id);
  assert.equal((await cancel(id)).status, 409);
});

test("in-flight initial delivery and reminder claims prevent cancellation until released", async () => {
  const { id, signer } = await seed();
  await duringEnvelopeActivity(id, async () => assert.equal((await cancel(id)).status, 409));
  const claim = randomUUID();
  assert.ok(await storage.atomicClaimResendDelivery(signer.id, claim));
  assert.equal((await cancel(id)).status, 409);
  await storage.releaseResendDeliveryClaim(signer.id, claim);
  assert.equal((await cancel(id)).status, 200);
});

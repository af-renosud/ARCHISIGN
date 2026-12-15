import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { envelopes } from "@shared/schema";
import { latestDispatch, partnerSendPending, rejected, started, uncertain } from "@shared/partnerDispatch";
import { db, pool } from "../../db";
import { storage } from "../../storage";
import { dispatchPartnerInvitations } from "../PartnerInvitationService";
import { loadEmailSettings } from "../NotificationService";

const ids: number[] = [];
after(async () => {
  if (ids.length) await db.delete(envelopes).where(inArray(envelopes.id, ids));
  await pool.end();
});

async function draft(withSigner = true) {
  const envelope = await storage.createEnvelope({
    subject: "Synthetic partner dispatch", status: "draft", origin: "archidoc",
    originalPdfUrl: "/uploads/fixture.pdf", webhookUrl: "https://receiver.example.test/events",
  });
  ids.push(envelope.id);
  if (withSigner) await storage.createSigner({ envelopeId: envelope.id, email: "test@example.test",
    fullName: "Synthetic", accessToken: randomUUID() });
  return { envelopeId: envelope.id, baseUrl: "https://example.test", tenant: "archidoc", ipAddress: null, idempotencyKey: null };
}

function providers() {
  const counts = { sent: 0, emitted: 0 };
  const deps = {
    settings: loadEmailSettings,
    send: async () => { counts.sent++; return { messageId: "fixture" }; },
    emit: async () => {
      counts.emitted++;
      return { delivered: true, eventId: randomUUID(), deliveryId: 1, attempts: 1, finalState: "succeeded" as const };
    },
  };
  return { counts, deps };
}

test("a pending claim is visible before mail; missing acknowledgement blocks stale retries after rollback", async () => {
  const input = await draft();
  const { counts, deps } = providers();
  let seenPending = false;
  const outcome = await dispatchPartnerInvitations(input, { ...deps, send: async () => {
    const inFlight = await storage.getEnvelope(input.envelopeId);
    seenPending = !!inFlight && latestDispatch(inFlight.auditEvents) === started && partnerSendPending(inFlight.auditEvents, inFlight.status);
    return {};
  } });
  assert.ok(seenPending);
  assert.equal(outcome, "unconfirmed");
  const current = await storage.getEnvelope(input.envelopeId);
  assert.equal(current?.status, "draft");
  assert.equal(latestDispatch(current.auditEvents), uncertain);
  assert.equal(await dispatchPartnerInvitations(input, deps), "not_claimed");
  assert.deepEqual(counts, { sent: 0, emitted: 0 });
});

test("empty recipients or unavailable settings never claim success; retry after setup failure sends once", async () => {
  const { counts, deps } = providers();
  const empty = await draft(false);
  assert.equal(await dispatchPartnerInvitations(empty, deps), "unconfirmed");
  assert.equal((await storage.getEnvelope(empty.envelopeId))?.status, "draft");
  const input = await draft();
  assert.equal(await dispatchPartnerInvitations(input, { ...deps, settings: async () => { throw Error("unavailable"); } }), "unconfirmed");
  assert.equal(latestDispatch(await storage.getAuditEvents(input.envelopeId)), rejected);
  assert.deepEqual(counts, { sent: 0, emitted: 0 });
  const outcomes = await Promise.all([dispatchPartnerInvitations(input, deps), dispatchPartnerInvitations(input, deps)]);
  assert.equal(outcomes.filter(o => o instanceof Date).length, 1);
  assert.deepEqual(counts, { sent: 1, emitted: 1 });
});

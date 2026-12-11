/**
 * Outbound webhook contract suite (docs/INTER_APP_CONTRACT_v1.0.md §3.1-§3.4,
 * §3.7, §3.9, §3.10).
 *
 * Emits every canonical event through the real EventDispatcher.emitEvent and
 * captures the exact bytes and headers put on the wire (outbound HTTPS is
 * intercepted; the delivery ledger is an in-memory fake). Each payload is
 * validated against the contract schema, and its signature is checked with the
 * contract's own reference verifier for v2 tenants and the v1 scheme for
 * opted-out tenants.
 */
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { storage } from "../../storage";
import { buildEventPayload, emitEvent, type EventSpecificData } from "../EventDispatcher";
import { resetV2TenantConfigCache, verifyV1 } from "../WebhookSignature";
import { installFakeHttps } from "../../routes/__tests__/helpers/fakeOutboundHttps";
import {
  CANONICAL_EVENT_NAMES,
  expectShape,
  PRE_CAPTURE_SENTINEL,
  webhookPayload,
} from "../../routes/__tests__/helpers/partnerContractSchemas";

const SECRET = "webhook-contract-secret";
const WEBHOOK_URL = "https://93.184.216.34/api/webhooks/archisign";
const ENV_KEYS = ["ARCHISIGN_WEBHOOK_SECRET", "ARCHISIGN_WEBHOOK_V2_TENANTS", "ARCHISIGN_WEBHOOK_V2_DISABLED_TENANTS"] as const;
const LEDGER_KEYS = [
  "claimWebhookDelivery", "getWebhookDeliveryByEventId", "markWebhookDeliveryAttempt",
  "markWebhookDeliverySucceeded", "markWebhookDeliveryDeadLettered",
] as const;

const savedEnv: Record<string, string | undefined> = {};
const originals: Record<string, any> = {};
let https: ReturnType<typeof installFakeHttps>;
const ledger = new Map<number, any>();

/** §3.9.1 reference verifier, transcribed verbatim from the contract. */
function contractVerify({ secret, rawBody, timestampHeader, signatureHeader }: {
  secret: string; rawBody: string; timestampHeader?: string; signatureHeader?: string;
}): boolean {
  if (!timestampHeader || !signatureHeader) return false;
  const ts = parseInt(timestampHeader, 10);
  if (Math.abs(Date.now() - ts) > 5 * 60 * 1000) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${timestampHeader}.${rawBody}`).digest("hex");
  const received = signatureHeader.replace(/^sha256=/, "");
  if (expected.length !== received.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(received, "hex"));
}

const signedAt = "2026-06-01T12:00:00.000Z";

/** One representative payload per canonical event (§3.3). */
const EVENTS: EventSpecificData[] = [
  { event: "envelope.sent", signers: [{ email: "client@firm.example", name: "Marie Client" }] },
  { event: "envelope.queried", queryId: "q_abc", signerEmail: "client@firm.example", queryText: "What is the scope of lot 03?", queriedAt: "2026-06-01T09:00:00.000Z" },
  { event: "envelope.query_resolved", queryId: "q_abc", resolvedAt: "2026-06-01T10:00:00.000Z", resolverSource: "archisign_admin_ui", resolverEmail: "admin@firm.example", resolverActor: "architect", resolutionNote: "Scope clarified by phone" },
  { event: "envelope.declined", declinedBy: "client@firm.example", declinedAt: "2026-06-01T11:00:00.000Z", declineReason: "Wrong amount" },
  { event: "envelope.expired", expiredAt: "2026-06-08T00:00:00.000Z" },
  {
    event: "envelope.signed",
    signedAt,
    signedPdfFetchUrl: "https://archisign.example/api/v1/envelopes/5678/signed-pdf-fetch?exp=1&sig=ab",
    signedPdfFetchUrlExpiresAt: "2026-06-01T12:15:00.000Z",
    identityVerification: {
      method: "otp_email",
      otpIssuedAt: "2026-06-01T11:50:00.000Z",
      otpVerifiedAt: "2026-06-01T11:51:00.000Z",
      signerIpAddress: "2001:db8::42",
      signerUserAgent: "Mozilla/5.0 (Contract Test)",
      lastViewedAt: "2026-06-01T11:58:00.000Z",
      signedAt,
      authenticationId: `signer:42:${signedAt}`,
    },
  },
  { event: "envelope.retention_breach", originalSignedAt: signedAt, detectedAt: "2036-04-26T01:00:00.000Z", incidentRef: "INC-2036-04-26-0001", remediationContact: "vault-ops@archisign.example" },
];

before(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.ARCHISIGN_WEBHOOK_SECRET = SECRET;
  delete process.env.ARCHISIGN_WEBHOOK_V2_TENANTS;
  process.env.ARCHISIGN_WEBHOOK_V2_DISABLED_TENANTS = "archidoc";
  resetV2TenantConfigCache();
  let id = 0;
  const fake: Record<string, (...a: any[]) => Promise<any>> = {
    async claimWebhookDelivery(row: any) { const r = { id: ++id, ...row }; ledger.set(r.id, r); return r; },
    async getWebhookDeliveryByEventId(eventId: string) { return [...ledger.values()].find((d) => d.eventId === eventId); },
    async markWebhookDeliveryAttempt(i: number) { const d = ledger.get(i); if (d) d.attempts += 1; return d; },
    async markWebhookDeliverySucceeded(i: number) { const d = ledger.get(i); if (d) d.state = "succeeded"; return d; },
    async markWebhookDeliveryDeadLettered(i: number) { const d = ledger.get(i); if (d) d.state = "dead_lettered"; return d; },
  };
  for (const k of LEDGER_KEYS) {
    originals[k] = (storage as any)[k];
    (storage as any)[k] = fake[k];
  }
  https = installFakeHttps(() => ({ status: 200, body: "{}" }));
});

after(() => {
  https.restore();
  for (const k of LEDGER_KEYS) (storage as any)[k] = originals[k];
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  resetV2TenantConfigCache();
});

beforeEach(() => {
  https.captured.length = 0;
  ledger.clear();
});

test("the representative set covers exactly the seven canonical events (§3.1)", () => {
  assert.deepEqual(EVENTS.map((e) => e.event).sort(), [...CANONICAL_EVENT_NAMES].sort());
});

for (const eventData of EVENTS) {
  test(`${eventData.event}: v2 wire payload matches §3.2/§3.3 and verifies with the §3.9.1 reference verifier`, async () => {
    const result = await emitEvent({
      webhookUrl: WEBHOOK_URL,
      envelope: { id: 5678, externalRef: "architrak:devis:1234", origin: "architrak" },
      metadata: { devisId: 1234 },
      eventData,
      occurredAt: new Date("2026-06-01T12:00:01.000Z"),
      tenantKey: "architrak",
    });
    assert.equal(result.delivered, true);
    assert.equal(https.captured.length, 1, "exactly one delivery per eventId (§3.7)");
    const [wire] = https.captured;
    assert.equal(wire.url, WEBHOOK_URL);
    assert.equal(wire.method, "POST");
    assert.equal(wire.headers["content-type"], "application/json");
    assert.ok(Buffer.byteLength(wire.body) <= 1024 * 1024, "payload ≤ 1 MiB (§3.10)");

    const payload = expectShape(webhookPayload, JSON.parse(wire.body), `${eventData.event} payload`);
    assert.equal(payload.eventId, result.eventId, "eventId on the wire is the dedup key");
    assert.equal(payload.envelopeId, 5678);
    assert.equal(payload.externalRef, "architrak:devis:1234");
    assert.deepEqual(payload.metadata, { devisId: 1234 });
    assert.equal(payload.occurredAt, "2026-06-01T12:00:01.000Z");
    assert.ok(!("eventType" in payload), "wire field is `event`, never `eventType` (§3.2 note)");

    assert.match(wire.headers["x-archisign-signature"], /^sha256=[0-9a-f]{64}$/);
    assert.match(wire.headers["x-archisign-timestamp"], /^\d{13}$/, "timestamp is unix milliseconds");
    assert.ok(contractVerify({
      secret: SECRET,
      rawBody: wire.body,
      timestampHeader: wire.headers["x-archisign-timestamp"],
      signatureHeader: wire.headers["x-archisign-signature"],
    }), "signature verifies with the contract reference verifier");
    assert.equal(contractVerify({
      secret: SECRET,
      rawBody: wire.body.replace("5678", "5679"),
      timestampHeader: wire.headers["x-archisign-timestamp"],
      signatureHeader: wire.headers["x-archisign-signature"],
    }), false, "a modified body fails verification");
  });

  test(`${eventData.event}: v1 tenants receive the same payload signed with the v1 scheme`, async () => {
    await emitEvent({
      webhookUrl: WEBHOOK_URL,
      envelope: { id: 91, externalRef: null, origin: "archidoc" },
      eventData,
      tenantKey: "archidoc",
    });
    const [wire] = https.captured;
    const payload = expectShape(webhookPayload, JSON.parse(wire.body), `${eventData.event} v1 payload`);
    assert.equal(payload.externalRef, null);
    assert.equal(payload.metadata, null);
    assert.match(wire.headers["x-archisign-signature"], /^[0-9a-f]{64}$/);
    assert.equal(wire.headers["x-archisign-timestamp"], undefined);
    assert.ok(verifyV1(wire.body, SECRET, wire.headers["x-archisign-signature"]).ok);
  });
}

test("identityVerification accepts the pre-capture sentinel for legacy signers but stays strict (§3.4)", () => {
  const signed = EVENTS.find((e) => e.event === "envelope.signed")!;
  const common = { envelopeId: 1, externalRef: null, metadata: null, occurredAt: signedAt };
  const legacy = buildEventPayload(crypto.randomUUID(), common, {
    ...signed,
    identityVerification: {
      ...(signed as any).identityVerification,
      otpIssuedAt: PRE_CAPTURE_SENTINEL,
      otpVerifiedAt: PRE_CAPTURE_SENTINEL,
      lastViewedAt: PRE_CAPTURE_SENTINEL,
      signerIpAddress: PRE_CAPTURE_SENTINEL,
    },
  } as EventSpecificData);
  expectShape(webhookPayload, legacy, "legacy signed payload");

  const extraField = buildEventPayload(crypto.randomUUID(), common, {
    ...signed,
    identityVerification: { ...(signed as any).identityVerification, phone: "+33" },
  } as EventSpecificData);
  assert.throws(() => expectShape(webhookPayload, extraField, "9-field identityVerification"), /does not match/);

  const array = { ...buildEventPayload(crypto.randomUUID(), common, signed), identityVerification: [(signed as any).identityVerification] };
  assert.throws(() => expectShape(webhookPayload, array, "array identityVerification"), /does not match/);
});

test("non-canonical event names never reach the wire (§3.1)", async () => {
  await assert.rejects(
    emitEvent({
      webhookUrl: WEBHOOK_URL,
      envelope: { id: 1, externalRef: null, origin: "architrak" },
      eventData: { event: "envelope.completed" } as unknown as EventSpecificData,
      tenantKey: "architrak",
    }),
    /Non-canonical event name/,
  );
  assert.equal(https.captured.length, 0);
});

test("re-emitting a delivered eventId does not send a second webhook (§3.7)", async () => {
  const eventId = crypto.randomUUID();
  const opts = {
    webhookUrl: WEBHOOK_URL,
    envelope: { id: 7, externalRef: null, origin: "architrak" },
    eventData: EVENTS[0],
    eventId,
    tenantKey: "architrak",
  };
  const first = await emitEvent(opts);
  // The real ledger's unique eventId makes the second claim lose.
  const fakeClaim = (storage as any).claimWebhookDelivery;
  (storage as any).claimWebhookDelivery = async () => null;
  try {
    const second = await emitEvent(opts);
    assert.equal(second.eventId, first.eventId);
    assert.equal(second.finalState, "succeeded");
  } finally {
    (storage as any).claimWebhookDelivery = fakeClaim;
  }
  assert.equal(https.captured.length, 1);
});

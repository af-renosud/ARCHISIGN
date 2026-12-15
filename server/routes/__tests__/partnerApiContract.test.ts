import { signerEmailDeps } from "../../services/NotificationService";
/**
 * Partner API contract suite (docs/INTER_APP_CONTRACT_v1.0.md).
 *
 * Drives every /api/v1/* endpoint over HTTP, mounted exactly as server/routes.ts
 * mounts them, and validates success bodies, error shapes, API-key handling and
 * rate-limit behaviour against the schemas in helpers/partnerContractSchemas.ts.
 * Storage is an in-memory fake, files go to the test sandbox, outbound HTTPS
 * (pdfFetchUrl downloads, webhooks) is intercepted, and emails are recorded,
 * never sent.
 */
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { storage } from "../../storage";
import { db } from "../../db";
import { ContactService } from "../../services/ContactService";
import { buildSignedPdfFetchHandler, buildV1EnvelopesRouter } from "../v1Envelopes";
import { buildV1ContactsRouter } from "../v1Contacts";
import { _resetBucketsForTest, rateLimit } from "../../middleware/rateLimit";
import { sandboxWrite } from "../../testSandbox";
import { resetV2TenantConfigCache, verifyV1, verifyV2 } from "../../services/WebhookSignature";
import { installFakeHttps, type CapturedRequest } from "./helpers/fakeOutboundHttps";
import * as schema from "./helpers/partnerContractSchemas";

const ARCHIDOC_KEY = "contract-archidoc-key";
const ARCHITRAK_KEY = "contract-architrak-key";
const WEBHOOK_SECRET = "contract-webhook-secret";
// Literal public IPs: the SSRF guard accepts them without a DNS lookup, and
// the intercepted https.request means nothing is actually contacted.
const PARTNER_HOST = "https://93.184.216.34";
const WEBHOOK_URL = `${PARTNER_HOST}/api/webhooks/archisign`;

const ENV_KEYS = [
  "NODE_ENV", "ARCHISIGN_TEST_SANDBOX", "ARCHISIGN_TEST_STORAGE_DIR", "ARCHIDOC_API_KEY", "ARCHITRAK_API_KEY",
  "ARCHISIGN_WEBHOOK_SECRET", "ARCHISIGN_SIGNED_URL_SECRET", "ARCHISIGN_WEBHOOK_V2_TENANTS",
  "ARCHISIGN_WEBHOOK_V2_DISABLED_TENANTS", "ARCHISIGN_RETENTION_REMEDIATION_CONTACT",
] as const;
const savedEnv: Record<string, string | undefined> = {};
const originals: Record<string, any> = {};

let baseUrl = "";
let server: ReturnType<express.Application["listen"]>;
let sandboxDir = "";
let https: ReturnType<typeof installFakeHttps>;
let partnerPdf: Buffer;
let oversizedFetch = false;

// ---------------------------------------------------------------------------
// In-memory storage
// ---------------------------------------------------------------------------

const apiAudits: Array<{ id: number; envelopeId: number; eventType: string; metadata?: string }> = [];
const envelopes = new Map<number, any>();
const signers = new Map<number, any[]>();
const contacts = new Map<number, any>();
const dedup = new Map<string, any>();
const deliveries = new Map<number, any>();
const nextId = { envelope: 1000, signer: 5000, contact: 0, delivery: 0 };

function fakeStorage(): Record<string, (...args: any[]) => Promise<any>> {
  return {
    async createEnvelope(input: any) {
      const row = { id: ++nextId.envelope, createdAt: new Date(), updatedAt: new Date(), expiresAt: null, status: "draft", ...input };
      envelopes.set(row.id, row);
      signers.set(row.id, []);
      return row;
    },
    async createSigner(input: any) {
      const row = { id: ++nextId.signer, signedAt: null, ...input };
      signers.get(input.envelopeId)?.push(row);
      return row;
    },
    async createAnnotation(input: any) { return { id: 1, ...input }; },
    async createAuditEvent(ev: any) { apiAudits.push({ ...ev, id: apiAudits.length + 1 }); return ev; },
    async getAuditEvents(id: number) { return apiAudits.filter(e => e.envelopeId === id); },
    async atomicReleaseEnvelopeSend(id: number, at: Date) {
      const env = envelopes.get(id);
      if (!env || env.status !== "sent" || env.updatedAt !== at) return null;
      env.status = "draft";
      return env;
    },
    async getEnvelope(id: number) {
      const env = envelopes.get(id);
      return env ? { ...env, signers: signers.get(id) ?? [], communicationLogs: [], auditEvents: apiAudits.filter(e => e.envelopeId === id) } : undefined;
    },
    async getSignersByEnvelope(id: number) { return signers.get(id) ?? []; },
    async atomicClaimEnvelopeSend(id: number, at: Date) {
      const env = envelopes.get(id);
      if (!env || env.status !== "draft") return null;
      Object.assign(env, { status: "sent", updatedAt: at });
      return env;
    },
    async getAllSettings() { return []; },
    async claimWebhookDelivery(row: any) {
      const created = { id: ++nextId.delivery, ...row };
      deliveries.set(created.id, created);
      return created;
    },
    async getWebhookDeliveryByEventId(eventId: string) {
      return [...deliveries.values()].find((d) => d.eventId === eventId);
    },
    async markWebhookDeliveryAttempt(id: number) {
      const d = deliveries.get(id); if (d) d.attempts += 1; return d;
    },
    async markWebhookDeliverySucceeded(id: number) {
      const d = deliveries.get(id); if (d) d.state = "succeeded"; return d;
    },
    async markWebhookDeliveryDeadLettered(id: number) {
      const d = deliveries.get(id); if (d) d.state = "dead_lettered"; return d;
    },
    async getContactById(i: number) { return contacts.get(i) ?? null; },
    async getContactByArchidocUserId(uid: string) {
      for (const r of contacts.values()) if (r.archidocUserId === uid) return r;
      return null;
    },
    async getContactBySourceEmail() { return null; },
    async createContact(input: any) {
      const row = {
        id: ++nextId.contact, createdAt: new Date(), updatedAt: new Date(),
        archidocUserId: null, organization: null, role: null, phone: null,
        archidocSourceUpdatedAt: null, lastUsedAt: null, archivedAt: null, ...input,
      };
      contacts.set(row.id, row);
      return row;
    },
    async updateContact(i: number, patch: any) {
      const r = contacts.get(i); if (!r) return null;
      const next = { ...r, ...patch, updatedAt: new Date() };
      contacts.set(i, next); return next;
    },
    async archiveContact(i: number) {
      const r = contacts.get(i); if (!r) return null;
      const next = { ...r, archivedAt: new Date() };
      contacts.set(i, next); return next;
    },
    async bumpContactLastUsedByEmail() {},
    async getBulkDedupRow(tenant: string, batchId: string, uid: string) {
      return dedup.get(`${tenant}::${batchId}::${uid}`);
    },
    async recordBulkDedupRow(row: any) {
      const k = `${row.tenant}::${row.batchId}::${row.archidocUserId}`;
      if (!dedup.has(k)) dedup.set(k, row);
    },
  };
}

function seedEnvelope(fields: Record<string, unknown>, signerRows: Array<Record<string, unknown>> = []): number {
  const id = ++nextId.envelope;
  envelopes.set(id, {
    id, origin: "architrak", status: "draft", subject: "Seeded", externalRef: `architrak:devis:${id}`,
    webhookUrl: WEBHOOK_URL, createdAt: new Date(), updatedAt: new Date("2026-06-01T10:00:00Z"), expiresAt: null,
    signedPdfUrl: null, retentionBreachAt: null, retentionDetectedAt: null, retentionIncidentRef: null,
    placementReviewState: "not_required", placementRevision: 0, placementApprovedRevision: null,
    placementConfidence: null, placementReasons: null, message: null, gmailThreadId: null,
    ...fields,
  });
  signers.set(id, signerRows.map((s) => ({ id: ++nextId.signer, envelopeId: id, email: "client@firm.example", fullName: "Marie Client", accessToken: "t".repeat(48), signedAt: null, ...s })));
  return id;
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

interface Reply { status: number; body: any; headers: Headers; raw: Buffer }

async function call(method: string, urlPath: string, opts: { key?: string | null; body?: unknown } = {}): Promise<Reply> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const key = opts.key === undefined ? ARCHITRAK_KEY : opts.key;
  if (key) headers["X-API-KEY"] = key;
  const res = await fetch(baseUrl + urlPath, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const raw = Buffer.from(await res.arrayBuffer());
  let body: any = null;
  try { body = raw.length ? JSON.parse(raw.toString("utf8")) : null; } catch { /* binary */ }
  return { status: res.status, body, headers: res.headers, raw };
}

/** §3.6.2: every 2xx partner response carries X-RateLimit-Remaining. */
function expectRateLimitHeader(r: Reply) {
  const remaining = r.headers.get("x-ratelimit-remaining");
  assert.ok(remaining !== null && /^\d+$/.test(remaining), `X-RateLimit-Remaining missing on ${r.status}`);
}

function webhooks(): CapturedRequest[] {
  return https.captured.filter((c) => c.url.startsWith(WEBHOOK_URL));
}

async function makePdf(text: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  page.drawText(text, { x: 72, y: 760, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
  return Buffer.from(await doc.save());
}

const createBody = () => ({
  subject: "Devis lot 03",
  body: "Please review and sign.",
  pdfFetchUrl: `${PARTNER_HOST}/signed/devis-1234.pdf?token=abc`,
  externalRef: "architrak:devis:1234",
  metadata: { devisId: 1234, lot: "03" },
  signers: [{ email: "client@firm.example", fullName: "Marie Client" }],
  webhookUrl: WEBHOOK_URL,
  expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
  identityVerification: { method: "otp_email" },
});

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

before(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  sandboxDir = await mkdtemp(path.join(os.tmpdir(), "archisign-contract-"));
  Object.assign(process.env, {
    NODE_ENV: "test",
    ARCHISIGN_TEST_SANDBOX: "1",
    ARCHISIGN_TEST_STORAGE_DIR: sandboxDir,
    ARCHIDOC_API_KEY: ARCHIDOC_KEY,
    ARCHITRAK_API_KEY: ARCHITRAK_KEY,
    ARCHISIGN_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ARCHISIGN_SIGNED_URL_SECRET: "contract-signed-url-secret",
    ARCHISIGN_RETENTION_REMEDIATION_CONTACT: "vault-ops@archisign.example",
  });
  delete process.env.ARCHISIGN_WEBHOOK_V2_TENANTS;
  process.env.ARCHISIGN_WEBHOOK_V2_DISABLED_TENANTS = "archidoc";
  resetV2TenantConfigCache();

  const fake = fakeStorage();
  for (const [k, fn] of Object.entries(fake)) {
    originals[`storage.${k}`] = (storage as any)[k];
    (storage as any)[k] = fn;
  }
  originals["db.transaction"] = (db as any).transaction;
  (db as any).transaction = async (fn: any) => fn({});
  originals["ContactService.bumpLastUsed"] = ContactService.bumpLastUsed;
  (ContactService as any).bumpLastUsed = async () => {};

  partnerPdf = await makePdf("Devis lot 03 - partner document");
  https = installFakeHttps((req) => {
    if (req.url.startsWith(WEBHOOK_URL)) return { status: 200, body: "{}" };
    if (req.url.startsWith(`${PARTNER_HOST}/signed/`)) {
      return oversizedFetch
        ? { status: 200, headers: { "content-length": String(26 * 1024 * 1024) }, body: "" }
        : { status: 200, headers: { "content-type": "application/pdf" }, body: partnerPdf };
    }
    return { status: 404, body: "" };
  });

  const app = express();
  app.use(express.json({ limit: "25mb" }));
  // Same mount order as server/routes.ts.
  app.get("/api/v1/envelopes/:envelopeId/signed-pdf-fetch", buildSignedPdfFetchHandler());
  app.use("/api/v1", buildV1EnvelopesRouter());
  app.use("/api/v1", buildV1ContactsRouter());
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

after(async () => {
  https.restore();
  for (const [k, v] of Object.entries(originals)) {
    if (k.startsWith("storage.")) (storage as any)[k.slice(8)] = v;
  }
  (db as any).transaction = originals["db.transaction"];
  (ContactService as any).bumpLastUsed = originals["ContactService.bumpLastUsed"];
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  resetV2TenantConfigCache();
  _resetBucketsForTest();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(sandboxDir, { recursive: true, force: true });
});

beforeEach(() => {
  _resetBucketsForTest();
  https.captured.length = 0;
  oversizedFetch = false;
});

// ---------------------------------------------------------------------------
// API keys (§3.5 "401 invalid X-API-KEY")
// ---------------------------------------------------------------------------

test("every API-key endpoint rejects a missing or unknown key with the 401 shape", async () => {
  const endpoints: Array<[string, string, unknown?]> = [
    ["POST", "/api/v1/envelopes/create", createBody()],
    ["POST", "/api/v1/envelopes/1/send", {}],
    ["GET", "/api/v1/envelopes/1/signed-pdf-url"],
    ["PUT", "/api/v1/contacts/archidoc/u1", {}],
    ["DELETE", "/api/v1/contacts/archidoc/u1"],
    ["POST", "/api/v1/contacts/archidoc/bulk", { rows: [] }],
  ];
  for (const [method, url, body] of endpoints) {
    for (const key of [null, "not-a-real-key"]) {
      const r = await call(method, url, { key, body });
      assert.equal(r.status, 401, `${method} ${url} key=${key}`);
      schema.expectShape(schema.apiKeyRejected, r.body, `${method} ${url} 401`);
    }
  }
});

// ---------------------------------------------------------------------------
// §3.5.1 create
// ---------------------------------------------------------------------------

test("create (pdfFetchUrl) returns the §3.5.1 201 shape without placementReview for architrak", async () => {
  const r = await call("POST", "/api/v1/envelopes/create", { body: createBody() });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  expectRateLimitHeader(r);
  const body = schema.expectShape(schema.createEnvelopeResponse, r.body, "create 201");
  assert.equal(body.placementReview, undefined, "placementReview is archidoc-only");
  assert.equal(body.signers[0].otpDestination, "client@firm.example");
  assert.ok(body.signers[0].accessUrl.endsWith(`/sign/${body.signers[0].accessToken}`));
  assert.deepEqual(body.emailRendering, { subjectApplied: true, bodyApplied: true });
  assert.ok(https.captured.some((c) => c.url.startsWith(`${PARTNER_HOST}/signed/`)), "PDF fetched from pdfFetchUrl");
});

test("create (pdfBase64, archidoc, unresolved anchor) includes placementReview and warnings", async () => {
  const r = await call("POST", "/api/v1/envelopes/create", {
    key: ARCHIDOC_KEY,
    body: {
      subject: "Plans for signature",
      pdfBase64: partnerPdf.toString("base64"),
      signers: [{ email: "client@firm.example", fullName: "Marie Client", anchor: "[[SIG_CLIENT]]" }],
      webhookUrl: WEBHOOK_URL,
    },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const body = schema.expectShape(schema.createEnvelopeResponse, r.body, "archidoc create 201");
  assert.ok(body.placementReview, "archidoc receives placementReview");
  assert.ok(body.warnings && body.warnings.length > 0, "unresolved anchor produces a warning");
  assert.equal(body.emailRendering.bodyApplied, false);
});

test("create validation and PDF failures use the documented error shapes", async () => {
  const invalid = await call("POST", "/api/v1/envelopes/create", { body: { ...createBody(), webhookUrl: "not a url" } });
  assert.equal(invalid.status, 400);
  schema.expectShape(schema.invalidRequest, invalid.body, "create 400 fieldErrors");
  assert.ok(invalid.body.fieldErrors.webhookUrl);

  const pastExpiry = await call("POST", "/api/v1/envelopes/create", { body: { ...createBody(), expiresAt: "2020-01-01T00:00:00Z" } });
  assert.equal(pastExpiry.status, 400);
  schema.expectShape(schema.invalidRequest, pastExpiry.body, "create 400 message");

  const privateWebhook = await call("POST", "/api/v1/envelopes/create", { body: { ...createBody(), webhookUrl: "https://127.0.0.1/hook" } });
  assert.equal(privateWebhook.status, 400);
  schema.expectShape(schema.invalidRequest, privateWebhook.body, "create 400 unsafe webhook");

  oversizedFetch = true;
  const tooLarge = await call("POST", "/api/v1/envelopes/create", { body: createBody() });
  assert.equal(tooLarge.status, 413);
  schema.expectShape(schema.pdfTooLarge, tooLarge.body, "create 413");
});

// ---------------------------------------------------------------------------
// §3.5.2 send + envelope.sent webhook
// ---------------------------------------------------------------------------

test("send returns the §3.5.2 shape, emits one signed envelope.sent webhook, and is idempotent", async () => {
  const created = await call("POST", "/api/v1/envelopes/create", { body: createBody() });
  const id = created.body.envelopeId;
  https.captured.length = 0;

  const first = await call("POST", `/api/v1/envelopes/${id}/send`, { body: {} });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  expectRateLimitHeader(first);
  schema.expectShape(schema.sendEnvelopeResponse, first.body, "send 200");

  const hooks = webhooks();
  assert.equal(hooks.length, 1, "exactly one webhook per event (§3.7)");
  const payload = schema.expectShape(schema.webhookPayload, JSON.parse(hooks[0].body), "envelope.sent webhook");
  assert.equal(payload.event, "envelope.sent");
  assert.equal(payload.envelopeId, id);
  assert.equal(payload.externalRef, "architrak:devis:1234");
  // architrak is on v2 (default-on): sha256=<hex> over `${ts}.${rawBody}`.
  assert.match(hooks[0].headers["x-archisign-signature"], /^sha256=[0-9a-f]{64}$/);
  assert.ok(verifyV2({
    secret: WEBHOOK_SECRET,
    rawBody: hooks[0].body,
    timestampHeader: hooks[0].headers["x-archisign-timestamp"],
    signatureHeader: hooks[0].headers["x-archisign-signature"],
  }).ok, "v2 signature verifies");

  const again = await call("POST", `/api/v1/envelopes/${id}/send`, { body: {} });
  assert.equal(again.status, 200);
  schema.expectShape(schema.sendEnvelopeResponse, again.body, "re-send 200");
  assert.equal(again.body.sentAt, first.body.sentAt, "re-send returns the original sentAt");
  assert.equal(webhooks().length, 1, "re-send emits nothing");
});

test("send for a v2-disabled tenant signs the webhook with the v1 scheme", async () => {
  const id = seedEnvelope({ origin: "archidoc", externalRef: null }, [{}]);
  const r = await call("POST", `/api/v1/envelopes/${id}/send`, { key: ARCHIDOC_KEY, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [hook] = webhooks();
  schema.expectShape(schema.webhookPayload, JSON.parse(hook.body), "archidoc envelope.sent");
  assert.match(hook.headers["x-archisign-signature"], /^[0-9a-f]{64}$/);
  assert.equal(hook.headers["x-archisign-timestamp"], undefined);
  assert.ok(verifyV1(hook.body, WEBHOOK_SECRET, hook.headers["x-archisign-signature"]).ok);
});

test("send error shapes: 400, 404 (unknown and cross-tenant), 409 terminal, 409 placement review", async () => {
  const bad = await call("POST", "/api/v1/envelopes/abc/send", { body: {} });
  assert.equal(bad.status, 400);
  schema.expectShape(schema.invalidRequest, bad.body, "send 400");

  const missing = await call("POST", "/api/v1/envelopes/999999/send", { body: {} });
  assert.equal(missing.status, 404);
  schema.expectShape(schema.envelopeNotFound, missing.body, "send 404");

  const archidocOwned = seedEnvelope({ origin: "archidoc" });
  const crossTenant = await call("POST", `/api/v1/envelopes/${archidocOwned}/send`, { body: {} });
  assert.equal(crossTenant.status, 404, "another tenant's envelope is indistinguishable from a missing one");
  schema.expectShape(schema.envelopeNotFound, crossTenant.body, "send cross-tenant 404");

  for (const status of ["signed", "declined", "expired", "void"]) {
    const id = seedEnvelope({ status });
    const r = await call("POST", `/api/v1/envelopes/${id}/send`, { body: {} });
    assert.equal(r.status, 409, status);
    schema.expectShape(schema.envelopeTerminal, r.body, `send 409 ${status}`);
  }

  const needsReview = seedEnvelope({ origin: "archidoc", placementReviewState: "needs_review", placementConfidence: "low", placementReasons: "[]" });
  const blocked = await call("POST", `/api/v1/envelopes/${needsReview}/send`, { key: ARCHIDOC_KEY, body: {} });
  assert.equal(blocked.status, 409);
  schema.expectShape(schema.placementReviewRequired, blocked.body, "send 409 placement review");
});

// ---------------------------------------------------------------------------
// §3.5.3 signed-pdf-url + signed-pdf-fetch, §3.8 retention breach
// ---------------------------------------------------------------------------

test("signed-pdf-url returns a working 15-minute fetch URL for a signed envelope", async () => {
  const signedPdf = await makePdf("Signed document");
  await sandboxWrite("uploads", "contract-signed.pdf", signedPdf);
  const id = seedEnvelope({ status: "signed", signedPdfUrl: "/uploads/contract-signed.pdf" }, [{ signedAt: new Date("2026-06-01T12:00:00Z") }]);

  const r = await call("GET", `/api/v1/envelopes/${id}/signed-pdf-url`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  expectRateLimitHeader(r);
  const body = schema.expectShape(schema.signedPdfUrlResponse, r.body, "signed-pdf-url 200");
  const ttl = Date.parse(body.expiresAt) - Date.now();
  assert.ok(ttl > 14 * 60_000 && ttl <= 15 * 60_000, `TTL ${ttl}ms is 15 minutes`);

  const fetchPath = new URL(body.url).pathname + new URL(body.url).search;
  const download = await call("GET", fetchPath, { key: null });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-type"), "application/pdf");
  assert.ok(download.raw.equals(signedPdf), "fetch returns the stored signed PDF");

  const tampered = await call("GET", fetchPath.replace(/sig=([0-9a-f])/, (_m, c) => `sig=${c === "0" ? "1" : "0"}`), { key: null });
  assert.equal(tampered.status, 401);
  assert.deepEqual(tampered.body, { error: "invalid_signature_or_expired" });

  const malformed = await call("GET", `/api/v1/envelopes/${id}/signed-pdf-fetch`, { key: null });
  assert.equal(malformed.status, 400);
  assert.deepEqual(malformed.body, { error: "invalid_request" });
});

test("signed-pdf-url error shapes: 400, 404, 409 not signed, 410 retention breach", async () => {
  const bad = await call("GET", "/api/v1/envelopes/xyz/signed-pdf-url");
  assert.equal(bad.status, 400);
  schema.expectShape(schema.invalidRequest, bad.body, "signed-pdf-url 400");

  const missing = await call("GET", "/api/v1/envelopes/999999/signed-pdf-url");
  assert.equal(missing.status, 404);
  schema.expectShape(schema.envelopeNotFound, missing.body, "signed-pdf-url 404");

  const draft = seedEnvelope({ status: "sent" });
  const notSigned = await call("GET", `/api/v1/envelopes/${draft}/signed-pdf-url`);
  assert.equal(notSigned.status, 409);
  schema.expectShape(schema.envelopeNotSigned, notSigned.body, "signed-pdf-url 409");

  const breached = seedEnvelope({
    status: "signed", signedPdfUrl: "/uploads/gone.pdf",
    retentionBreachAt: new Date("2036-04-26T00:00:00Z"), retentionDetectedAt: new Date("2036-04-26T01:00:00Z"),
    retentionIncidentRef: "INC-2036-04-26-0001",
  }, [{ signedAt: new Date("2026-04-26T09:00:00Z") }]);
  const gone = await call("GET", `/api/v1/envelopes/${breached}/signed-pdf-url`);
  assert.equal(gone.status, 410);
  const body = schema.expectShape(schema.retentionBreach, gone.body, "signed-pdf-url 410");
  assert.equal(body.originalSignedAt, "2026-04-26T09:00:00.000Z");
  assert.equal(body.remediationContact, "vault-ops@archisign.example");

  // A fetch URL minted before the breach was detected now returns the reduced 410.
  const minted = (await import("../v1Envelopes")).mintSignedPdfUrl(breached, baseUrl);
  const fetchGone = await call("GET", new URL(minted.url).pathname + new URL(minted.url).search, { key: null });
  assert.equal(fetchGone.status, 410);
  schema.expectShape(schema.fetchRetentionBreach, fetchGone.body, "signed-pdf-fetch 410");
});

// ---------------------------------------------------------------------------
// §8 contacts channel
// ---------------------------------------------------------------------------

const contactRow = (id: string, sourceUpdatedAt: string, extra: Record<string, unknown> = {}) => ({
  id, email: `${id}@firm.example`, displayName: `Contact ${id}`, category: "client", sourceUpdatedAt, ...extra,
});

test("contacts PUT returns §8.4.1 applied and stale shapes (stale includes the current contact)", async () => {
  const applied = await call("PUT", "/api/v1/contacts/archidoc/c-1", { key: ARCHIDOC_KEY, body: contactRow("c-1", "2026-06-01T10:00:00Z") });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  expectRateLimitHeader(applied);
  const a = schema.expectShape(schema.contactUpsertResponse, applied.body, "contacts PUT applied");
  assert.equal(a.applied, true);

  const stale = await call("PUT", "/api/v1/contacts/archidoc/c-1", {
    key: ARCHIDOC_KEY, body: contactRow("c-1", "2026-05-01T10:00:00Z", { displayName: "Older name" }),
  });
  assert.equal(stale.status, 200);
  const s = schema.expectShape(schema.contactUpsertResponse, stale.body, "contacts PUT stale");
  assert.equal(s.applied, false);
  assert.equal(s.contact.displayName, "Contact c-1", "stale response carries the current contact unchanged");
});

test("contacts DELETE and bulk return the §8.4.2 / §8.4.3 shapes", async () => {
  await call("PUT", "/api/v1/contacts/archidoc/c-2", { key: ARCHIDOC_KEY, body: contactRow("c-2", "2026-06-01T10:00:00Z") });
  const archived = await call("DELETE", "/api/v1/contacts/archidoc/c-2", { key: ARCHIDOC_KEY });
  assert.equal(archived.status, 200);
  expectRateLimitHeader(archived);
  assert.equal(schema.expectShape(schema.contactArchiveResponse, archived.body, "DELETE").alreadyArchived, false);
  const unknown = await call("DELETE", "/api/v1/contacts/archidoc/never-seen", { key: ARCHIDOC_KEY });
  assert.equal(schema.expectShape(schema.contactArchiveResponse, unknown.body, "DELETE unknown").alreadyArchived, true);

  const bulk = await call("POST", "/api/v1/contacts/archidoc/bulk", {
    key: ARCHIDOC_KEY,
    body: { batchId: "batch-1", rows: [contactRow("b-1", "2026-06-01T10:00:00Z"), { id: "b-2", displayName: "No category" }] },
  });
  assert.equal(bulk.status, 200);
  expectRateLimitHeader(bulk);
  const b = schema.expectShape(schema.contactBulkResponse, bulk.body, "bulk");
  assert.deepEqual([b.accepted.length, b.rejected.length, b.batchId], [1, 1, "batch-1"]);

  const replay = await call("POST", "/api/v1/contacts/archidoc/bulk", {
    key: ARCHIDOC_KEY,
    body: { batchId: "batch-1", rows: [contactRow("b-1", "2026-06-01T10:00:00Z")] },
  });
  const rb = schema.expectShape(schema.contactBulkResponse, replay.body, "bulk replay");
  assert.equal(rb.accepted[0].deduplicated, true);
});

test("contacts error shapes: 403 other tenant, 400 invalid, 413 over 500 rows", async () => {
  for (const [method, url, body] of [
    ["PUT", "/api/v1/contacts/archidoc/c-3", contactRow("c-3", "2026-06-01T10:00:00Z")],
    ["DELETE", "/api/v1/contacts/archidoc/c-3", undefined],
    ["POST", "/api/v1/contacts/archidoc/bulk", { rows: [contactRow("c-3", "2026-06-01T10:00:00Z")] }],
  ] as const) {
    const r = await call(method, url, { key: ARCHITRAK_KEY, body });
    assert.equal(r.status, 403, `${method} ${url}`);
    schema.expectShape(schema.contactsTenantForbidden, r.body, `${method} 403`);
  }

  const invalid = await call("PUT", "/api/v1/contacts/archidoc/c-4", { key: ARCHIDOC_KEY, body: { displayName: "" } });
  assert.equal(invalid.status, 400);
  schema.expectShape(schema.invalidRequest, invalid.body, "contacts PUT 400");

  const emptyBulk = await call("POST", "/api/v1/contacts/archidoc/bulk", { key: ARCHIDOC_KEY, body: { rows: [] } });
  assert.equal(emptyBulk.status, 400);
  schema.expectShape(schema.invalidRequest, emptyBulk.body, "bulk 400");

  const rows = Array.from({ length: 501 }, (_, i) => contactRow(`o-${i}`, "2026-06-01T10:00:00Z"));
  const tooMany = await call("POST", "/api/v1/contacts/archidoc/bulk", { key: ARCHIDOC_KEY, body: { rows } });
  assert.equal(tooMany.status, 413);
  schema.expectShape(schema.contactsBulkTooLarge, tooMany.body, "bulk 413");
});

// ---------------------------------------------------------------------------
// §3.6 rate limits
// ---------------------------------------------------------------------------

function assert429(r: Reply, label: string) {
  assert.equal(r.status, 429, label);
  const body = schema.expectShape(schema.rateLimitExceeded, r.body, label);
  assert.equal(r.headers.get("retry-after"), String(body.retryAfter), "Retry-After header equals body.retryAfter (§3.6.1)");
  assert.equal(r.headers.get("x-ratelimit-remaining"), "0");
  return body;
}

test("burst limit: the 31st request in a family gets the §3.6.1 429; other families are independent", async () => {
  let last: Reply | null = null;
  for (let i = 0; i < 31; i++) last = await call("GET", "/api/v1/envelopes/999999/signed-pdf-url");
  const body = assert429(last!, "read burst 429");
  assert.equal(body.limit, "burst");
  assert.equal(body.ceiling, 30);
  assert.equal(body.family, undefined, "envelope families do not carry family");

  const otherFamily = await call("POST", "/api/v1/envelopes/999999/send", { body: {} });
  assert.equal(otherFamily.status, 404, "send family has its own bucket");
  const otherTenant = await call("GET", "/api/v1/envelopes/999999/signed-pdf-url", { key: ARCHIDOC_KEY });
  assert.equal(otherTenant.status, 404, "buckets are per tenant");
});

test("contacts burst 429 carries family: \"contacts\" (§8.2)", async () => {
  let last: Reply | null = null;
  for (let i = 0; i < 31; i++) last = await call("DELETE", `/api/v1/contacts/archidoc/burst-${i}`, { key: ARCHIDOC_KEY });
  const body = assert429(last!, "contacts burst 429");
  assert.equal(body.family, "contacts");
});

test("daily limit: request 5,001 in a day gets the §3.6.1 429 with limit \"daily\"", async () => {
  const middleware = rateLimit("create");
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    const run = () => {
      const headers: Record<string, string> = {};
      let status = 200;
      let body: any = null;
      let passed = false;
      const res: any = {
        setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; },
        status: (s: number) => { status = s; return res; },
        json: (b: unknown) => { body = b; return res; },
      };
      middleware({ apiKeyAuth: { tenant: "architrak", keyHash: "x" } } as any, res, () => { passed = true; });
      return { status, body, headers, passed };
    };
    for (let i = 0; i < 5000; i++) {
      const r = run();
      assert.ok(r.passed, `request ${i + 1} allowed`);
      now += 2000; // stay under the sustained rate so only the daily cap can trip
    }
    const blocked = run();
    assert.equal(blocked.passed, false);
    assert.equal(blocked.status, 429);
    const body = schema.expectShape(schema.rateLimitExceeded, blocked.body, "daily 429");
    assert.equal(body.limit, "daily");
    assert.equal(body.ceiling, 5000);
    assert.equal(blocked.headers["retry-after"], String(body.retryAfter));
    assert.equal(blocked.headers["x-ratelimit-remaining"], "0");
  } finally {
    Date.now = realNow;
  }
});

test("partner send: total rejection returns 503, remains draft, and a deliberate retry emits once", async t => {
  const id = seedEnvelope({ origin: "archidoc" }, [{}]);
  const path = `/api/v1/envelopes/${id}/send`;
  t.mock.method(signerEmailDeps, "alert", () => {});
  const send = t.mock.method(signerEmailDeps, "send", async () => {
    throw Object.assign(new Error("private provider diagnostic"), { response: { status: 403 } });
  });
  const failed = await call("POST", path, { body: {}, key: ARCHIDOC_KEY });
  assert.equal(failed.status, 503);
  assert.equal(envelopes.get(id).status, "draft");
  assert.equal(webhooks().length, 0);
  const audit = apiAudits.filter(e => e.envelopeId === id);
  assert.equal(audit.at(-1)?.eventType, "API invitation dispatch failed");
  assert.doesNotMatch(JSON.stringify({ failed: failed.body, audit }), /private provider diagnostic/);
  send.mock.restore();
  const retry = await call("POST", path, { body: {}, key: ARCHIDOC_KEY });
  assert.equal(retry.status, 200);
  assert.equal(webhooks().length, 1);
});

test("partner send: an in-flight request and an unknown outcome never produce a false 200 or duplicate", async t => {
  const id = seedEnvelope({}, [{}]);
  const send = () => call("POST", `/api/v1/envelopes/${id}/send`, { body: {} });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  t.mock.method(signerEmailDeps, "alert", () => {});
  const mail = t.mock.method(signerEmailDeps, "send", async () => {
    entered.resolve();
    await release.promise;
    throw new Error("timeout");
  });
  const first = send();
  await entered.promise;
  try {
    assert.equal((await send()).status, 503);
  } finally { release.resolve(); }
  assert.equal((await first).status, 503);
  assert.equal((await send()).status, 503);
  assert.equal(mail.mock.callCount(), 1);
  assert.equal(webhooks().length, 0);
  assert.equal(envelopes.get(id).status, "draft");
});

test("partner send: partial acceptance audits individual results and is not resent", async t => {
  const id = seedEnvelope({}, [{}, {}]);
  t.mock.method(signerEmailDeps, "alert", () => {});
  let attempts = 0;
  t.mock.method(signerEmailDeps, "send", async () => {
    if (++attempts === 1) return { id: "first-message" };
    throw new Error("timeout");
  });
  for (let i = 0; i < 2; i++) {
    const r = await call("POST", `/api/v1/envelopes/${id}/send`, { body: {} });
    assert.equal(r.status, 200);
    schema.expectShape(schema.sendEnvelopeResponse, r.body, "partial send");
  }
  assert.equal(attempts, 2);
  assert.equal(webhooks().length, 1);
  const results = JSON.parse(apiAudits.filter(e => e.envelopeId === id).at(-1)!.metadata!).emailResults;
  assert.deepEqual(results.map((r: { success: boolean }) => r.success), [true, false]);
});

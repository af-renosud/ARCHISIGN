import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { storage } from "../../storage";
import { db, pool } from "../../db";

// All domain persistence is mocked. Successful sign transactions deliberately
// stop before commit so this harness cannot enter notification/PDF delivery code.
let url: string;
let server: ReturnType<typeof createServer>;
let fields: any[];
let signer: any;
let envelope: any;
let writes: any[];
let audits: any[];
let stopBeforeCommit = false;
let claimAllowed = true;
const executor = {};
const originals = new Map<string, any>();
const transaction = db.transaction;

before(async () => {
  for (const key of ["getSignerByToken", "getEnvelope", "getEnvelopeForUpdate", "getSignersByEnvelope",
    "getAnnotationsByEnvelope", "getAnnotationsByEnvelopeAndSigner", "atomicClaimSign", "updateAnnotation",
    "createAnnotation", "createAuditEvent", "updateEnvelope"]) originals.set(key, (storage as any)[key]);
  Object.assign(storage, {
    getSignerByToken: async () => signer,
    getEnvelope: async () => envelope,
    getEnvelopeForUpdate: async () => envelope,
    getSignersByEnvelope: async () => [signer, { id: 2, signedAt: null }],
    getAnnotationsByEnvelope: async () => fields,
    getAnnotationsByEnvelopeAndSigner: async () => fields,
    atomicClaimSign: async () => claimAllowed ? { ...signer, signedAt: new Date() } : undefined,
    updateAnnotation: async (id: number, patch: any, tx: unknown) => {
      assert.equal(tx, executor);
      writes.push({ id, ...patch });
      Object.assign(fields.find(f => f.id === id), patch);
    },
    createAnnotation: async (data: any, tx: unknown) => {
      assert.equal(tx, executor); fields.push({ id: 99, ...data }); writes.push(data);
    },
    createAuditEvent: async (data: any, tx: unknown) => { assert.equal(tx, executor); audits.push(data); },
    updateEnvelope: async () => { throw new Error("Unexpected envelope completion"); },
  });
  (db as any).transaction = async (fn: any) => {
    const result = await fn(executor);
    if (stopBeforeCommit) throw Object.assign(new Error("Test stopped before commit and delivery"), { status: 503 });
    return result;
  };
  const { registerRoutes } = await import("../../routes");
  const app = express(); app.use(express.json());
  server = createServer(app); await registerRoutes(server, app);
  app.use((error: any, _req: any, res: any, _next: any) => res.status(error.status || 500).json({ message: error.message }));
  await new Promise<void>(resolve => server.listen(0, resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sign/fake`;
});
beforeEach(() => {
  signer = { id: 1, envelopeId: 1, fullName: "Example Client", email: "client@example.test", otpVerified: true, signedAt: null };
  envelope = { id: 1, totalPages: 2, status: "sent", signers: [signer], signaturePlacementMode: "admin_placed" };
  fields = [
    { id: 10, signerId: 1, pageNumber: 1, type: "initial", placed: true, value: "EC" },
    { id: 11, signerId: 1, pageNumber: 2, type: "initial", placed: true, value: null },
    { id: 12, signerId: 1, pageNumber: 1, type: "signature", placed: true, value: null },
  ];
  writes = []; audits = []; stopBeforeCommit = false; claimAllowed = true;
});
after(async () => {
  for (const [key, value] of Array.from(originals)) (storage as any)[key] = value;
  db.transaction = transaction;
  await new Promise<void>(resolve => server.close(() => resolve()));
  await pool.end();
});
async function post(path: string, body: any) {
  return fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
test("document state returns completed evidence and explicit combined requirement", async () => {
  const result = await (await fetch(url + "/document")).json();
  assert.deepEqual(result.initialed, [1]);
  assert.equal(result.signingFlow.finalPageInitialsRequired, true);
  assert.deepEqual(result.signingFlow.signaturePageNumbers, [1]);
});
test("sign rejects blank prior initials, omitted combined consent and unverified identities", async () => {
  fields[0].value = null;
  assert.equal((await post("/sign", { acknowledgeFinalPage: true, combineFinalPageInitials: true })).status, 400);
  fields[0].value = "EC";
  assert.equal((await post("/sign", { acknowledgeFinalPage: true })).status, 400);
  signer.otpVerified = false;
  assert.equal((await post("/sign", { acknowledgeFinalPage: true, combineFinalPageInitials: true })).status, 403);
  assert.deepEqual(writes, []);
});
test("combined initial and signature writes and evidence share the signing transaction", async () => {
  stopBeforeCommit = true;
  const response = await post("/sign", { acknowledgeFinalPage: true, combineFinalPageInitials: true });
  assert.equal(response.status, 503); // deliberate boundary before any external side effects
  assert.deepEqual(writes, [{ id: 11, value: "EC" }, { id: 12, value: "Example Client" }]);
  const evidence = audits.find(a => a.eventType === "Final page acknowledged with signature");
  assert.deepEqual(JSON.parse(evidence.metadata), { pageNumber: 2, combinedInitialFieldIds: [11], explicitConsent: true });
});
test("failed concurrent sign claim cannot apply initials or signature", async () => {
  claimAllowed = false;
  assert.equal((await post("/sign", { acknowledgeFinalPage: true, combineFinalPageInitials: true })).status, 400);
  assert.deepEqual(writes, []);
});
test("initials reject out-of-range, fractional and out-of-sequence pages", async () => {
  for (const pageNumber of [0, 3, 1.5]) assert.equal((await post("/initial", { pageNumber })).status, 400);
  fields[0].value = null;
  assert.equal((await post("/initial", { pageNumber: 2 })).status, 400);
  assert.deepEqual(writes, []);
});
test("existing final initials remain intact and terminal documents cannot change", async () => {
  fields[1].value = "EC";
  stopBeforeCommit = true;
  assert.equal((await post("/sign", {})).status, 503);
  assert.deepEqual(writes, [{ id: 12, value: "Example Client" }]);
  envelope.status = "void";
  assert.equal((await post("/sign", {})).status, 409);
  assert.equal((await post("/initial", { pageNumber: 1 })).status, 409);
});

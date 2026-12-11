import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "net";
import { buildReadinessHandler, readinessToken, type ReadinessDeps } from "../readiness";

async function call(deps: ReadinessDeps, headers: Record<string, string> = {}) {
  const app = express();
  app.get("/ready", buildReadinessHandler(deps));
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/ready`, { headers });
    return { status: res.status, body: await res.json(), cache: res.headers.get("cache-control") };
  } finally {
    server.close();
  }
}

const SECRET = "unit-test-secret";
const good = { "X-Readiness-Token": readinessToken(SECRET) };

test("missing or wrong token returns 404 and never pings the database", async () => {
  let pinged = 0;
  const deps = { secret: () => SECRET, ping: async () => { pinged++; } };
  assert.equal((await call(deps)).status, 404);
  assert.equal((await call(deps, { "X-Readiness-Token": "nope" })).status, 404);
  assert.equal((await call(deps, { "X-Readiness-Token": readinessToken("other") })).status, 404);
  assert.equal(pinged, 0);
});

test("no configured secret disables the endpoint", async () => {
  assert.equal((await call({ secret: () => undefined, ping: async () => {} }, good)).status, 404);
});

test("valid token and responsive database returns ready", async () => {
  const r = await call({ secret: () => SECRET, ping: async () => {} }, good);
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "ready");
  assert.equal(r.body.database, "ok");
  assert.equal(r.cache, "no-store");
});

test("database failure returns 503 with a fixed reason, not the driver error", async () => {
  const r = await call({ secret: () => SECRET, ping: async () => { throw new Error("password authentication failed for user x at host y"); } }, good);
  assert.equal(r.status, 503);
  assert.deepEqual(Object.keys(r.body).sort(), ["database", "latencyMs", "status"]);
  assert.equal(r.body.database, "error");
  assert.ok(!JSON.stringify(r.body).includes("password"));
});

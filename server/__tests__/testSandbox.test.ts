import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "fs/promises";
import os from "os";
import path from "path";
import { isTestSandbox, sandboxPath, sandboxWrite, sandboxRead, sandboxExists, sandboxDelete, sandboxSendEmail } from "../testSandbox";

const saved = { ...process.env };
after(() => { process.env = saved; });

function withEnv(env: Record<string, string | undefined>, fn: () => void) {
  const prev = { ...process.env };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  try { fn(); } finally { process.env = prev; }
}

test("sandbox never engages in production, even when the flag is set", () => {
  withEnv({ ARCHISIGN_TEST_SANDBOX: "1", NODE_ENV: "production" }, () => assert.equal(isTestSandbox(), false));
  withEnv({ ARCHISIGN_TEST_SANDBOX: "1", NODE_ENV: undefined }, () => assert.equal(isTestSandbox(), false));
  withEnv({ ARCHISIGN_TEST_SANDBOX: undefined, NODE_ENV: "development" }, () => assert.equal(isTestSandbox(), false));
  withEnv({ ARCHISIGN_TEST_SANDBOX: "1", NODE_ENV: "development" }, () => assert.equal(isTestSandbox(), true));
  withEnv({ ARCHISIGN_TEST_SANDBOX: "1", NODE_ENV: "test" }, () => assert.equal(isTestSandbox(), true));
});

test("sandbox rejects path traversal in file names", () => {
  for (const bad of ["../x.pdf", "a/b.pdf", "a\\b.pdf", ""]) {
    assert.throws(() => sandboxPath("uploads", bad), /Invalid file name/);
  }
});

test("sandbox round-trips files and records emails without bodies", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "archisign-sandbox-"));
  process.env.ARCHISIGN_TEST_STORAGE_DIR = dir;
  try {
    await sandboxWrite("uploads", "doc.pdf", Buffer.from("%PDF-1.4"));
    assert.equal(await sandboxExists("uploads", "doc.pdf"), true);
    assert.equal((await sandboxRead("uploads", "doc.pdf"))?.toString(), "%PDF-1.4");
    await sandboxDelete("uploads", "doc.pdf");
    assert.equal(await sandboxExists("uploads", "doc.pdf"), false);
    assert.equal(await sandboxRead("uploads", "missing.pdf"), null);

    const first = await sandboxSendEmail("a@example.test", "Subject");
    const reply = await sandboxSendEmail("a@example.test", "Re: Subject", first.threadId);
    assert.equal(reply.threadId, first.threadId);
    assert.notEqual(reply.id, first.id);
    const outbox = await readFile(path.join(dir, "outbox.jsonl"), "utf-8");
    const lines = outbox.trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.deepEqual(Object.keys(lines[0]).sort(), ["at", "id", "subject", "threadId", "to"]);
  } finally {
    delete process.env.ARCHISIGN_TEST_STORAGE_DIR;
    await rm(dir, { recursive: true, force: true });
  }
});

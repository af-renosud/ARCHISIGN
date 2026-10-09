import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import multer from "multer";
import type { Server } from "node:http";
import { unlink } from "node:fs/promises";
import { upload } from "../pdfUpload";

let server: Server;
let baseUrl: string;

before(async () => {
  const app = express();
  app.post("/upload", upload.single("pdf"), async (req, res) => {
    const result = { body: req.body, size: req.file?.size };
    if (req.file) await unlink(req.file.path);
    res.json(result);
  });
  const asyncUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 16 },
    fileFilter: (_req, _file, cb) => setTimeout(() => cb(null, true), 50),
  });
  app.post("/async-filter", asyncUpload.single("pdf"), (_req, res) => res.sendStatus(200));
  app.use((err: any, _req: any, res: any, _next: any) => {
    res.status(400).json({ code: err.code, message: err.message });
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
});

test("PDF uploads retain flat text and JSON fields", async () => {
  const form = new FormData();
  form.append("subject", "Security regression fixture");
  form.append("signers", JSON.stringify([{ fullName: "Test", email: "test@example.test" }]));
  form.append("pdf", new Blob(["%PDF-1.7\n"], { type: "application/pdf" }), "fixture.pdf");
  const response = await fetch(`${baseUrl}/upload`, { method: "POST", body: form });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.body.subject, "Security regression fixture");
  assert.equal(JSON.parse(result.body.signers)[0].fullName, "Test");
  assert.equal(result.size, 9);
});

test("oversized field array indexes are rejected before sparse-array allocation", async () => {
  const form = new FormData();
  form.append("items[4294967294]", "attack");
  form.append("items[key]", "attack");
  const response = await fetch(`${baseUrl}/upload`, {
    method: "POST", body: form, signal: AbortSignal.timeout(2_000),
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "LIMIT_FIELD_ARRAY_INDEX");
});

test("non-PDF files remain rejected", async () => {
  const form = new FormData();
  form.append("pdf", new Blob(["not a PDF"], { type: "text/plain" }), "fixture.txt");
  const response = await fetch(`${baseUrl}/upload`, { method: "POST", body: form });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).message, "Only PDF files are allowed");
});

test("asynchronous file filters cannot miss the file size limit", async () => {
  const form = new FormData();
  form.append("pdf", new Blob(["x".repeat(100)], { type: "application/pdf" }), "large.pdf");
  const response = await fetch(`${baseUrl}/async-filter`, { method: "POST", body: form });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "LIMIT_FILE_SIZE");
});

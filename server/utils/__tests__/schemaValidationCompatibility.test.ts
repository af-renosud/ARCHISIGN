import assert from "node:assert/strict";
import test from "node:test";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  createApiEnvelopeRequestSchema,
  createSignerRequestSchema,
  insertAnnotationSchema,
  localContactCreateSchema,
  wishlistCreateRequestSchema,
} from "../../../shared/schema";

test("API metadata accepts arbitrary JSON object values after the Zod upgrade", () => {
  const metadata = { project: "Plans", count: 2, nested: { approved: true }, tags: ["a"], empty: null };
  const request = { signerEmail: "signer@example.com", pdfBase64: "fixture" };
  assert.deepEqual(createApiEnvelopeRequestSchema.parse({ ...request, metadata }).metadata, metadata);
  assert.equal(createApiEnvelopeRequestSchema.parse({ ...request, metadata: null }).metadata, null);
  assert.equal(createApiEnvelopeRequestSchema.parse(request).metadata, undefined);
  assert.equal(createApiEnvelopeRequestSchema.safeParse({ ...request, metadata: [] }).success, false);
});

test("signer validation preserves field-level errors and strips unknown properties", () => {
  assert.deepEqual(
    createSignerRequestSchema.parse({ email: "signer@example.com", fullName: "Signer", admin: true }),
    { email: "signer@example.com", fullName: "Signer" },
  );
  const invalid = createSignerRequestSchema.safeParse({ email: "invalid", fullName: "" });
  assert.equal(invalid.success, false);
  if (!invalid.success) {
    assert.deepEqual(invalid.error.flatten().fieldErrors, {
      email: ["Invalid signer email"],
      fullName: ["Signer name is required"],
    });
  }
});

test("Drizzle-generated insert schemas validate with the same Zod runtime", () => {
  const annotation = { envelopeId: 1, signerId: 2, pageNumber: 1, type: "initial", xPos: 10, yPos: 20, width: 30, height: 40 };
  assert.deepEqual(insertAnnotationSchema.parse(annotation), annotation);
  assert.equal(insertAnnotationSchema.safeParse({ ...annotation, type: "unknown" }).success, false);
});

test("contact form resolver applies defaults and returns invalid email errors", async () => {
  const resolve = zodResolver(localContactCreateSchema);
  const options = { fields: {}, shouldUseNativeValidation: false };
  const valid = await resolve({ email: "contact@example.com", displayName: "Contact" }, undefined, options);
  assert.deepEqual(valid.errors, {});
  assert.equal(valid.values.category, "other");
  const invalid = await resolve({ email: "invalid", displayName: "" }, undefined, options);
  assert.deepEqual(invalid.values, {});
  assert.equal(invalid.errors.email?.message, "Invalid email");
  assert.equal(invalid.errors.displayName?.message, "Display name is required");
});

test("wishlist form resolver applies the default kind and returns title errors", async () => {
  const resolve = zodResolver(wishlistCreateRequestSchema);
  const options = { fields: {}, shouldUseNativeValidation: false };
  const valid = await resolve({ title: "Add a feature" }, undefined, options);
  assert.deepEqual(valid.errors, {});
  assert.equal(valid.values.kind, "function");
  const invalid = await resolve({ title: "" }, undefined, options);
  assert.equal(invalid.errors.title?.message, "Title is required");
});

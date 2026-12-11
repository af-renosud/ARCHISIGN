/**
 * Wire schemas for the partner (ArchiDoc / Architrak) API, transcribed from
 * docs/INTER_APP_CONTRACT_v1.0.md. Each schema cites the contract section it
 * comes from. Objects are strict: a field that is not in the contract (or in a
 * documented additive amendment) fails the contract tests, so new response
 * fields need a contract rev before they ship.
 *
 * Test-only: these schemas describe the contract; they are not used to build
 * responses.
 */
import { z } from "zod";

const isoDateTime = z.string().datetime({ offset: true });
const positiveInt = z.number().int().positive();

// ---------------------------------------------------------------------------
// §3.5.1 POST /api/v1/envelopes/create (+ §9 v1.4, §10 v1.5, §11 v1.6 additive)
// ---------------------------------------------------------------------------

export const createEnvelopeResponse = z.object({
  envelopeId: positiveInt,
  status: z.literal("draft"),
  createdAt: isoDateTime,
  expiresAt: isoDateTime.nullable(),
  signers: z.array(z.object({
    id: positiveInt,
    accessToken: z.string().min(16),
    accessUrl: z.string().url(),
    otpDestination: z.string().email(),
  }).strict()).min(1),
  // §9.1 (v1.4 §3.5.1.1(c)): echo of what the invitation email renders.
  emailRendering: z.object({
    subjectApplied: z.boolean(),
    bodyApplied: z.boolean(),
  }).strict(),
  // ArchiDoc tenant only: placement-review state for prepared signature pages.
  placementReview: z.object({
    state: z.string().min(1),
    confidence: z.string().nullable(),
    reasons: z.array(z.unknown()),
    automaticSendAllowed: z.boolean(),
  }).strict().optional(),
  // §10.1 (v1.5): anchor resolution warnings, omitted when clean.
  warnings: z.array(z.object({
    code: z.string().min(1),
    signerEmail: z.string(),
    anchor: z.string().optional(),
    message: z.string(),
  }).strict()).min(1).optional(),
}).strict();

// ---------------------------------------------------------------------------
// §3.5.2 POST /api/v1/envelopes/:envelopeId/send
// ---------------------------------------------------------------------------

export const sendEnvelopeResponse = z.object({
  envelopeId: positiveInt,
  status: z.enum(["sent", "viewed", "queried"]),
  sentAt: isoDateTime,
}).strict();

// ---------------------------------------------------------------------------
// §3.5.3 GET /api/v1/envelopes/:envelopeId/signed-pdf-url
// ---------------------------------------------------------------------------

export const signedPdfUrlResponse = z.object({
  url: z.string().url().regex(/\/api\/v1\/envelopes\/\d+\/signed-pdf-fetch\?exp=\d+&sig=[0-9a-f]{64}$/),
  expiresAt: isoDateTime,
}).strict();

// ---------------------------------------------------------------------------
// Error shapes
// ---------------------------------------------------------------------------

/** 401 from API-key auth (§3.5.x "401 invalid X-API-KEY"). */
export const apiKeyRejected = z.object({ message: z.string().min(1) }).strict();

/** 400 request validation failures. */
export const invalidRequest = z.object({
  error: z.literal("invalid_request"),
  message: z.string().optional(),
  fieldErrors: z.record(z.string(), z.array(z.string())).optional(),
}).strict().refine((b) => b.message !== undefined || b.fieldErrors !== undefined, "message or fieldErrors required");

/** 404 envelope not found (§3.5.2, §3.5.3). Cross-tenant ids also 404. */
export const envelopeNotFound = z.object({ error: z.literal("envelope_not_found") }).strict();

/** 409 /send against a terminal envelope (§3.5.2). */
export const envelopeTerminal = z.object({
  error: z.literal("envelope_terminal"),
  envelopeId: positiveInt,
  status: z.enum(["signed", "declined", "expired", "void"]),
  message: z.string().min(1),
}).strict();

/** 409 /send for an ArchiDoc envelope whose signature placement awaits review. */
export const placementReviewRequired = z.object({
  error: z.literal("placement_review_required"),
  code: z.literal("placement_review_required"),
  message: z.string().min(1),
  placementReviewState: z.string().min(1),
  placementConfidence: z.string().nullable(),
  reasons: z.array(z.unknown()),
  envelopeId: positiveInt,
}).strict();

/** 409 signed-pdf-url before the envelope is signed. */
export const envelopeNotSigned = z.object({
  error: z.literal("envelope_not_signed"),
  envelopeId: positiveInt,
  status: z.string().min(1),
}).strict();

/** §3.8 410 retention_breach body (read endpoints). */
export const retentionBreach = z.object({
  error: z.literal("retention_breach"),
  envelopeId: positiveInt,
  originalSignedAt: isoDateTime,
  detectedAt: isoDateTime,
  incidentRef: z.string().min(1),
  remediationContact: z.string().min(1),
}).strict();

/**
 * 410 from the signed-URL fetch endpoint. The fetch URL is a short-lived
 * download link rather than a partner read endpoint, so it returns the
 * reduced body; partners learn the full §3.8 detail from signed-pdf-url.
 */
export const fetchRetentionBreach = z.object({
  error: z.literal("retention_breach"),
  envelopeId: positiveInt,
  incidentRef: z.string().min(1),
}).strict();

/** 413 PDF over 25 MiB (§3.5.1). */
export const pdfTooLarge = z.object({
  error: z.literal("pdf_too_large"),
  message: z.string().min(1),
}).strict();

/** §3.6.1 429 body; §8.2 adds `family: "contacts"` on the contacts channel. */
export const rateLimitExceeded = z.object({
  error: z.literal("rate_limit_exceeded"),
  retryAfter: positiveInt,
  limit: z.enum(["sustained", "burst", "daily"]),
  currentUsage: z.number().int().nonnegative(),
  ceiling: positiveInt,
  family: z.literal("contacts").optional(),
}).strict();

// ---------------------------------------------------------------------------
// §8 Contacts channel (v1.3, v1.3.1)
// ---------------------------------------------------------------------------

/** §8.3 wire fields of a contact. Storage bookkeeping fields may accompany them. */
export const contact = z.object({
  archidocUserId: z.string().min(1),
  email: z.string().email().nullable(),
  displayName: z.string().min(1),
  organization: z.string().nullable(),
  category: z.enum(["client", "contractor", "partner", "internal", "other"]),
  role: z.string().nullable(),
  phone: z.string().nullable(),
}).passthrough();

/** §8.4.1 PUT response: applied, or stale with the current contact. */
export const contactUpsertResponse = z.union([
  z.object({ applied: z.literal(true), contact }).strict(),
  z.object({ applied: z.literal(false), reason: z.literal("stale"), contact }).strict(),
]);

/** §8.4.2 DELETE response. */
export const contactArchiveResponse = z.object({
  archived: z.literal(true),
  alreadyArchived: z.boolean(),
}).strict();

/** §8.4.3 bulk response (+ §8.9 v1.3.1 batchId / dedup markers). */
export const contactBulkResponse = z.object({
  accepted: z.array(z.object({
    id: z.string().min(1),
    applied: z.boolean(),
    reason: z.string().optional(),
    contactId: positiveInt.optional(),
    deduplicated: z.literal(true).optional(),
  }).strict()),
  rejected: z.array(z.object({
    id: z.string().min(1),
    error: z.string().min(1),
    deduplicated: z.literal(true).optional(),
  }).strict()),
  batchId: z.string().min(1).optional(),
}).strict();

/** §8.1 non-archidoc tenant on the contacts channel. */
export const contactsTenantForbidden = z.object({
  error: z.literal("tenant_forbidden"),
  message: z.string().min(1),
}).strict();

/** §8.4.3 bulk over 500 rows (§8.9 adds the machine-readable limit). */
export const contactsBulkTooLarge = z.object({
  error: z.literal("payload_too_large"),
  message: z.string().min(1),
  limit: z.object({ kind: z.literal("row_count"), ceiling: z.literal(500) }).strict(),
}).strict();

// ---------------------------------------------------------------------------
// §3.1-§3.4 Outbound webhook payloads
// ---------------------------------------------------------------------------

/**
 * Sentinel the signing route writes into identityVerification for signers who
 * signed before the field was captured; receivers store it verbatim.
 */
export const PRE_CAPTURE_SENTINEL = "unavailable_pre_capture";
const isoOrSentinel = z.union([isoDateTime, z.literal(PRE_CAPTURE_SENTINEL)]);

/** §3.4 frozen 8-field identityVerification object. */
export const identityVerification = z.object({
  method: z.literal("otp_email"),
  otpIssuedAt: isoOrSentinel,
  otpVerifiedAt: isoOrSentinel,
  signerIpAddress: z.union([z.ipv4(), z.ipv6(), z.literal(PRE_CAPTURE_SENTINEL)]),
  signerUserAgent: z.string().min(1),
  lastViewedAt: isoOrSentinel,
  signedAt: isoDateTime,
  authenticationId: z.string().min(1),
}).strict();

/** §3.2 common envelope shared by every event. */
const common = {
  eventId: z.string().uuid(),
  envelopeId: positiveInt,
  externalRef: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  occurredAt: isoDateTime,
};

/** §3.3 per-event fields, discriminated on the wire field `event`. */
export const webhookPayload = z.discriminatedUnion("event", [
  z.object({ ...common, event: z.literal("envelope.sent"),
    signers: z.array(z.object({ email: z.string().email(), name: z.string().min(1) }).strict()).min(1) }).strict(),
  z.object({ ...common, event: z.literal("envelope.queried"),
    queryId: z.string().min(1), signerEmail: z.string().email(), queryText: z.string().min(1), queriedAt: isoDateTime }).strict(),
  z.object({ ...common, event: z.literal("envelope.query_resolved"),
    queryId: z.string().min(1), resolvedAt: isoDateTime,
    resolverSource: z.enum(["archisign_admin_ui", "external"]),
    resolverEmail: z.string().email().nullable(),
    resolverActor: z.enum(["architect", "system"]),
    resolutionNote: z.string().nullable() }).strict(),
  z.object({ ...common, event: z.literal("envelope.declined"),
    declinedBy: z.string().min(1), declinedAt: isoDateTime, declineReason: z.string() }).strict(),
  z.object({ ...common, event: z.literal("envelope.expired"), expiredAt: isoDateTime }).strict(),
  z.object({ ...common, event: z.literal("envelope.signed"),
    signedAt: isoDateTime,
    signedPdfFetchUrl: z.string().url(),
    signedPdfFetchUrlExpiresAt: isoDateTime,
    identityVerification }).strict(),
  z.object({ ...common, event: z.literal("envelope.retention_breach"),
    originalSignedAt: isoDateTime, detectedAt: isoDateTime,
    incidentRef: z.string().min(1), remediationContact: z.string().min(1) }).strict(),
]);

/** §3.1 the seven canonical event names. */
export const CANONICAL_EVENT_NAMES = [
  "envelope.sent",
  "envelope.queried",
  "envelope.query_resolved",
  "envelope.declined",
  "envelope.expired",
  "envelope.signed",
  "envelope.retention_breach",
] as const;

/** Assert a body matches a schema, with a readable failure message. */
export function expectShape<T extends z.ZodTypeAny>(schema: T, body: unknown, label: string): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new Error(`${label} does not match the partner contract:\n${issues}\nbody: ${JSON.stringify(body)}`);
  }
  return result.data;
}

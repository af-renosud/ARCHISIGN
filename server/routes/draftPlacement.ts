import { storage, type DbExecutor } from "../storage";
import { db } from "../db";
import { invalidatedPlacementPatch } from "../services/PlacementReviewService";

// Draft field-layout mutations: lock the envelope, apply the change, and
// invalidate any placement approval atomically. Moved word for word from
// server/routes.ts (now exported); shared by envelope, signer and field routes.

export async function invalidatePlacementReview(
  envelope: NonNullable<Awaited<ReturnType<typeof storage.getEnvelopeForUpdate>>>,
  reason: { code: string; message: string },
  ipAddress: string | null,
  executor: DbExecutor = db,
): Promise<void> {
  const patch = invalidatedPlacementPatch(envelope, reason);
  if (!patch) return;
  const wasSendable = envelope.placementReviewState === "ready" || envelope.placementReviewState === "approved";
  await storage.updateEnvelope(envelope.id, patch, executor);
  if (wasSendable) {
    await storage.createAuditEvent({
      envelopeId: envelope.id,
      eventType: "Signature placement approval invalidated",
      actorEmail: null,
      ipAddress,
      metadata: JSON.stringify(reason),
    }, executor);
  }
}

export async function mutateDraftPlacement<T>(
  envelopeId: number,
  reason: { code: string; message: string },
  ipAddress: string | null,
  mutation: (executor: DbExecutor, lockedEnvelope: NonNullable<Awaited<ReturnType<typeof storage.getEnvelopeForUpdate>>>) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const lockedEnvelope = await storage.getEnvelopeForUpdate(envelopeId, tx);
    if (!lockedEnvelope) {
      throw Object.assign(new Error("Envelope not found"), { status: 404, code: "envelope_not_found" });
    }
    if (lockedEnvelope.status !== "draft") {
      throw Object.assign(new Error("Envelope can only be edited while in draft status"), {
        status: 409,
        code: "envelope_not_draft",
      });
    }
    const result = await mutation(tx, lockedEnvelope);
    await invalidatePlacementReview(lockedEnvelope, reason, ipAddress, tx);
    return result;
  });
}

import { revokedToken } from "../storage/recipientAccess";
import { eq } from "drizzle-orm";
import { signers } from "@shared/schema";
import { db } from "../db";
import { storage, RESEND_DELIVERY_CLAIM_TIMEOUT_MS } from "../storage";
import { emitEvent } from "./EventDispatcher";
import { closeWhenIdle } from "./EnvelopeActivity";

function refuse(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

interface Cancellation {
  id: number;
  reason: string;
  actorEmail: string;
  ipAddress: string | null;
}

export async function cancelEnvelope(input: Cancellation, dispatch = emitEvent) {
  const { id, actorEmail, reason, ipAddress } = input;
  const { envelope, at } = await closeWhenIdle(id, () => db.transaction(async tx => {
    // Same lock order as final signature and initial placement: envelope first.
    const envelope = await storage.getEnvelopeForUpdate(id, tx);
    if (!envelope) refuse(404, "Envelope not found");
    if (envelope.deletedAt || envelope.signedPdfUrl || envelope.documentHash ||
        !["sent", "viewed", "queried"].includes(envelope.status)) {
      refuse(409, "Only outstanding invitations can be cancelled. Refresh the envelope.");
    }
    const recipients = await tx.select().from(signers).where(eq(signers.envelopeId, id)).for("update");
    const at = new Date();
    if (!recipients.some(s => !s.signedAt)) refuse(409, "No outstanding invitations remain.");
    if (recipients.some(s => s.resendDeliveryClaimId && s.resendDeliveryClaimedAt &&
        at.getTime() - s.resendDeliveryClaimedAt.getTime() <= RESEND_DELIVERY_CLAIM_TIMEOUT_MS)) {
      refuse(409, "A reminder is being delivered. Try again shortly.");
    }
    for (const signer of recipients) {
      // Keep only a non-usable fingerprint for the cancelled-link message.
      // Retain signedAt, OTP evidence timestamps, annotations and audit history.
      await storage.updateSigner(signer.id, {
        accessToken: revokedToken(signer.accessToken), accessTokenRotatedAt: at,
        otpCode: null, otpExpiresAt: null, otpVerified: false,
        resendDeliveryClaimId: null, resendDeliveryClaimedAt: null,
      }, tx);
    }
    await storage.updateEnvelope(id, { status: "void", declineReason: reason }, tx);
    await storage.createAuditEvent({ envelopeId: id, eventType: "Envelope cancelled", actorEmail,
      ipAddress, metadata: JSON.stringify({ reason, previousStatus: envelope.status }) }, tx);
    return { envelope, at };
  }));

  // No silent partner exception: the receiver contract requires a decline.
  // Failure to notify must never restore signing rights or prompt a second cancel.
  let notification: "not_required" | "delivered" | "failed" = "not_required";
  if (envelope.webhookUrl) {
    try {
      const result = await dispatch({
        webhookUrl: envelope.webhookUrl,
        envelope: { id, origin: envelope.origin, externalRef: envelope.externalRef },
        tenantKey: envelope.origin ?? undefined, occurredAt: at,
        eventData: { event: "envelope.declined", declinedBy: "archisign_admin",
          declinedAt: at.toISOString(), declineReason: reason },
      });
      notification = result.delivered ? "delivered" : "failed";
    } catch {
      console.error(`Cancellation notification failed for envelope ${id}`);
      notification = "failed";
    }
  }
  return { id, status: "void", notification };
}

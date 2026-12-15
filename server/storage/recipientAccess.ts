import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { envelopes, signers } from "@shared/schema";
import { db } from "../db";

export function revokedToken(token: string) {
  return `void:${createHash("sha256").update(token).digest("hex")}`;
}

export async function findRecipient(token: string) {
  const [result] = await db.select({ signer: signers, status: envelopes.status })
    .from(signers).innerJoin(envelopes, eq(envelopes.id, signers.envelopeId))
    .where(inArray(signers.accessToken, [token, revokedToken(token)]));
  if (!result) return undefined;
  if (result.status === "void" || result.signer.accessToken.startsWith("void:")) {
    throw Object.assign(new Error("The sender cancelled this signing request."), {
      status: 410, code: "envelope_cancelled",
    });
  }
  return result.signer;
}

// Re-evaluated on the locked signer row after a concurrent cancellation.
export const activeInvitation = sql`${signers.accessToken} NOT LIKE 'void:%'`;

export async function claimReminder(signerId: number, claimId: string, staleBefore: Date) {
  const [updated] = await db.update(signers).set({
    resendDeliveryClaimId: claimId, resendDeliveryClaimedAt: new Date(),
  }).where(and(
    eq(signers.id, signerId), activeInvitation, isNull(signers.signedAt),
    or(isNull(signers.resendDeliveryClaimId), isNull(signers.resendDeliveryClaimedAt),
      lt(signers.resendDeliveryClaimedAt, staleBefore)),
  )).returning();
  return updated;
}

import { started, confirmed, rejected, uncertain, partnerSendPending } from "@shared/partnerDispatch";
import { db } from "../db";
import { storage } from "../storage";
import { sendSigningInvitation, loadEmailSettings } from "./NotificationService";
import { emitEvent } from "./EventDispatcher";

interface SendInput {
  envelopeId: number;
  tenant: string;
  ipAddress: string | null;
  idempotencyKey: string | null;
  baseUrl: string;
}
interface Attempt {
  signerId: number;
  success: boolean;
  threadId: string | null;
  error: "rejected" | "unknown" | null;
}

function definitelyRejected(error: unknown) {
  // A timeout, connection loss or server error may follow actual acceptance.
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  return status !== undefined && [400, 401, 403, 404, 413, 422, 429].includes(status);
}

export async function dispatchPartnerInvitations(input: SendInput, deps = {
  send: sendSigningInvitation, settings: loadEmailSettings, emit: emitEvent,
}): Promise<Date | "not_claimed" | "unconfirmed"> {
  const { envelopeId, tenant, ipAddress, idempotencyKey, baseUrl } = input;
  const sentAt = new Date();
  const audit = { envelopeId, actorEmail: null, ipAddress };
  const envelope = await db.transaction(async tx => {
    const claim = await storage.atomicClaimEnvelopeSend(envelopeId, sentAt, undefined, tx);
    if (!claim) return null;
    // Recheck after taking the row lock: a prior attempt may have returned
    // to draft while this caller waited. Never repeat an ambiguous delivery.
    if (partnerSendPending(await storage.getAuditEvents(envelopeId, tx), "draft")) {
      await storage.atomicReleaseEnvelopeSend(envelopeId, sentAt, tx);
      return null;
    }
    await storage.createAuditEvent({ ...audit, eventType: started }, tx);
    const signers = await storage.getSignersByEnvelope(envelopeId, tx);
    return { ...claim, signers };
  });
  if (!envelope) return "not_claimed";

  const emailResults: Attempt[] = [];
  // No database lock or connection is held while calling a provider.
  const settings = await deps.settings().catch(() => null);
  if (settings) {
    for (const signer of envelope.signers) {
      try {
        const result = await deps.send(
          { email: signer.email, fullName: signer.fullName, accessToken: signer.accessToken },
          envelope, baseUrl, settings,
        );
        if (!result.messageId && !result.threadId) throw new Error("No provider acknowledgement");
        emailResults.push({ signerId: signer.id, success: true, threadId: result.threadId ?? null, error: null });
      } catch (error) {
        emailResults.push({ signerId: signer.id, success: false, threadId: null,
          error: definitelyRejected(error) ? "rejected" : "unknown" });
      }
    }
  }
  const metadata = JSON.stringify({ tenant, idempotencyKey, emailResults,
    ...(!settings ? { failure: "settings_unavailable" } : !envelope.signers.length ? { failure: "no_recipients" } : {}) });
  if (!emailResults.some(r => r.success)) {
    await db.transaction(async tx => {
      const released = await storage.atomicReleaseEnvelopeSend(envelopeId, sentAt, tx);
      const needsReview = !released || emailResults.some(r => r.error === "unknown");
      await storage.createAuditEvent({ ...audit, eventType: needsReview ? uncertain : rejected, metadata }, tx);
    });
    return "unconfirmed";
  }

  // Partial acceptance is final for this dispatch. Retrying the entire list
  // would duplicate invitations. Keep each recipient's outcome in the audit.
  await storage.createAuditEvent({ ...audit, eventType: confirmed, metadata });
  if (envelope.webhookUrl) {
    try {
      await deps.emit({ webhookUrl: envelope.webhookUrl,
        envelope: { id: envelopeId, externalRef: envelope.externalRef, origin: envelope.origin },
        eventData: { event: "envelope.sent", signers: envelope.signers.map(s => ({ email: s.email, name: s.fullName })) },
        occurredAt: sentAt, tenantKey: tenant });
    } catch {
      console.error(`Invitation webhook dispatch failed for envelope ${envelopeId}`);
    }
  }
  return sentAt;
}

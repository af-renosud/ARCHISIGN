import type { AuditEvent } from "./schema";

export const started = "API invitation dispatch started";
export const confirmed = "Envelope sent via API";
export const rejected = "API invitation dispatch failed";
export const uncertain = "API invitation delivery uncertain — check sent mail before retrying";
const outcomes = new Set([started, confirmed, rejected, uncertain, "Envelope sent for signing"]);

// A sent-state claim is not proof that mail was accepted. Persist the pending
// marker with the claim so a competing request or restart cannot report success.
export function latestDispatch(events: AuditEvent[]) {
  return events.filter(e => outcomes.has(e.eventType)).sort((a, b) => b.id - a.id)[0]?.eventType;
}

export function partnerSendPending(events: AuditEvent[], status: string) {
  const latest = latestDispatch(events);
  if (!latest) return false; // Historical envelopes predate dispatch markers.
  return latest === started || latest === uncertain ||
    (latest === rejected && status !== "draft");
}

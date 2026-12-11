import { sendEmail } from "../gmail";
import { isTestSandbox } from "../testSandbox";

/**
 * Operational alerts to the office admins.
 *
 * Sent through the existing email service to ARCHISIGN_ALERT_EMAILS (CSV,
 * default: the office notification address). Each alert kind is rate-limited:
 * at most one email per kind per window (ARCHISIGN_ALERT_MIN_INTERVAL_MINUTES,
 * default 60). Alerts raised during the window are counted and summarised in
 * the next email, so a burst of failures produces one message, not hundreds.
 *
 * Alerts never throw and never block the operation that raised them. Bodies
 * contain record ids and fixed reason codes only, never signer addresses.
 *
 * Emails are only sent in production, or in the test sandbox (where they are
 * recorded to the local outbox). In development and under the test runner
 * the alert is logged instead, so local work never emails the office.
 */

export type AlertKind = "integrity_check" | "webhook_delivery" | "signer_email";

export const DEFAULT_ALERT_RECIPIENT = "help@renosud.com";
const DEFAULT_INTERVAL_MINUTES = 60;
const MAX_DETAIL_LINES = 10;

const KIND_TITLES: Record<AlertKind, string> = {
  integrity_check: "Nightly integrity check failed",
  webhook_delivery: "Webhook deliveries are failing",
  signer_email: "Signer emails failed to send",
};

export interface AlertInput {
  kind: AlertKind;
  /** One-line summary of this occurrence, e.g. "envelope 42: invitation failed". No personal data. */
  summary: string;
}

export interface AlertDeps {
  send: (to: string, subject: string, html: string) => Promise<unknown>;
  now: () => number;
  deliveryEnabled: () => boolean;
  log: (message: string) => void;
}

interface KindState {
  lastSentAt: number | null;
  pending: string[];
  suppressed: number;
}

export interface AlertOutcome {
  sent: boolean;
  reason: "sent" | "rate_limited" | "delivery_disabled" | "send_failed" | "no_recipients";
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function alertRecipients(): string[] {
  const raw = process.env.ARCHISIGN_ALERT_EMAILS;
  if (raw === undefined) return [DEFAULT_ALERT_RECIPIENT];
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function alertIntervalMs(): number {
  const minutes = Number(process.env.ARCHISIGN_ALERT_MIN_INTERVAL_MINUTES);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_INTERVAL_MINUTES) * 60_000;
}

const defaultDeps: AlertDeps = {
  send: (to, subject, html) => sendEmail(to, subject, html),
  now: () => Date.now(),
  deliveryEnabled: () => process.env.NODE_ENV === "production" || isTestSandbox(),
  log: (message) => console.warn(message),
};

export function createAlerter(deps: AlertDeps = defaultDeps) {
  const state = new Map<AlertKind, KindState>();

  function kindState(kind: AlertKind): KindState {
    let s = state.get(kind);
    if (!s) {
      s = { lastSentAt: null, pending: [], suppressed: 0 };
      state.set(kind, s);
    }
    return s;
  }

  async function raise(input: AlertInput): Promise<AlertOutcome> {
    const s = kindState(input.kind);
    const now = deps.now();
    if (s.pending.length < MAX_DETAIL_LINES) s.pending.push(`${new Date(now).toISOString()} ${input.summary}`);
    else s.suppressed++;

    if (s.lastSentAt !== null && now - s.lastSentAt < alertIntervalMs()) {
      deps.log(`[alert] ${input.kind} rate-limited; will be included in the next alert`);
      return { sent: false, reason: "rate_limited" };
    }

    const recipients = alertRecipients();
    if (recipients.length === 0) {
      deps.log(`[alert] ${input.kind}: no recipients configured`);
      return { sent: false, reason: "no_recipients" };
    }

    // Claim the window before awaiting so concurrent failures do not all send.
    const lines = s.pending;
    const extra = s.suppressed;
    s.lastSentAt = now;
    s.pending = [];
    s.suppressed = 0;

    if (!deps.deliveryEnabled()) {
      deps.log(`[alert] ${input.kind} (not emailed outside production): ${lines.length + extra} occurrence(s)`);
      return { sent: false, reason: "delivery_disabled" };
    }

    const title = KIND_TITLES[input.kind];
    const total = lines.length + extra;
    const subject = `[ArchiSign alert] ${title}${total > 1 ? ` (${total} occurrences)` : ""}`;
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px;">
        <h2 style="color: #dc2626; margin-top: 0;">${escapeHtml(title)}</h2>
        <p>${total} occurrence(s) since the last alert of this type:</p>
        <ul>${lines.map((l) => `<li><code>${escapeHtml(l)}</code></li>`).join("")}</ul>
        ${extra > 0 ? `<p>…and ${extra} more.</p>` : ""}
        <p style="color: #64748b; font-size: 12px;">Further alerts of this type are held for ${Math.round(alertIntervalMs() / 60_000)} minutes and then sent together. Check the server logs and the envelope audit trails for details.</p>
      </div>`;

    let failed = 0;
    for (const to of recipients) {
      try {
        await deps.send(to, subject, html);
      } catch {
        failed++;
      }
    }
    if (failed === recipients.length) {
      deps.log(`[alert] ${input.kind}: alert email failed to send`);
      return { sent: false, reason: "send_failed" };
    }
    deps.log(`[alert] ${input.kind}: alert email sent (${total} occurrence(s))`);
    return { sent: true, reason: "sent" };
  }

  return { raise, reset: () => state.clear() };
}

const alerter = createAlerter();

/** Raise an operational alert. Never throws. */
export async function raiseAlert(input: AlertInput): Promise<AlertOutcome> {
  try {
    return await alerter.raise(input);
  } catch {
    console.warn(`[alert] ${input.kind}: alert handling failed`);
    return { sent: false, reason: "send_failed" };
  }
}

/** Fire-and-forget wrapper for call sites that must not wait on email. */
export function raiseAlertInBackground(input: AlertInput): void {
  void raiseAlert(input);
}

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createAlerter, alertRecipients, DEFAULT_ALERT_RECIPIENT, type AlertDeps, type AlertInput } from "../AlertService";
import { runIntegrityCheckWithAlerts } from "../../jobs/scheduler";
import { sendSigningInvitation, sendOtpEmail, signerEmailDeps, type EmailSettings } from "../NotificationService";

const ENV_KEYS = ["ARCHISIGN_ALERT_EMAILS", "ARCHISIGN_ALERT_MIN_INTERVAL_MINUTES"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function harness(overrides: Partial<AlertDeps> = {}) {
  const sent: Array<{ to: string; subject: string; html: string }> = [];
  const logs: string[] = [];
  let clock = Date.parse("2026-12-11T08:00:00Z");
  const deps: AlertDeps = {
    send: async (to, subject, html) => { sent.push({ to, subject, html }); },
    now: () => clock,
    deliveryEnabled: () => true,
    log: (m) => logs.push(m),
    ...overrides,
  };
  return { alerter: createAlerter(deps), sent, logs, advance: (ms: number) => { clock += ms; } };
}

const webhookFailure: AlertInput = { kind: "webhook_delivery", summary: "envelope.signed for envelope 7 gave up" };

test("recipients default to the office address and honour ARCHISIGN_ALERT_EMAILS", () => {
  assert.deepEqual(alertRecipients(), [DEFAULT_ALERT_RECIPIENT]);
  process.env.ARCHISIGN_ALERT_EMAILS = " a@renosud.com, b@renosud.com ,";
  assert.deepEqual(alertRecipients(), ["a@renosud.com", "b@renosud.com"]);
});

test("the first alert of a kind is emailed to every recipient", async () => {
  process.env.ARCHISIGN_ALERT_EMAILS = "a@renosud.com,b@renosud.com";
  const h = harness();
  const out = await h.alerter.raise(webhookFailure);
  assert.deepEqual(out, { sent: true, reason: "sent" });
  assert.deepEqual(h.sent.map((m) => m.to), ["a@renosud.com", "b@renosud.com"]);
  assert.match(h.sent[0].subject, /^\[ArchiSign alert\] Webhook deliveries are failing$/);
  assert.match(h.sent[0].html, /envelope 7 gave up/);
});

test("a burst is rate-limited per kind and summarised in the next alert", async () => {
  const h = harness();
  await h.alerter.raise(webhookFailure);
  for (let i = 0; i < 25; i++) {
    h.advance(60_000);
    const r = await h.alerter.raise({ kind: "webhook_delivery", summary: `failure ${i}` });
    assert.equal(r.reason, "rate_limited");
  }
  assert.equal(h.sent.length, 1, "no flood during the window");

  // Another kind is not held back by the webhook window.
  const other = await h.alerter.raise({ kind: "signer_email", summary: "invitation email failed for envelope 3" });
  assert.equal(other.sent, true);

  h.advance(60 * 60_000);
  const next = await h.alerter.raise({ kind: "webhook_delivery", summary: "failure after window" });
  assert.equal(next.sent, true);
  const digest = h.sent[2];
  assert.match(digest.subject, /\(26 occurrences\)/);
  assert.match(digest.html, /failure 0/);
  assert.match(digest.html, /and 16 more/, "detail lines are capped; the rest are counted");
});

test("the window length is configurable", async () => {
  process.env.ARCHISIGN_ALERT_MIN_INTERVAL_MINUTES = "5";
  const h = harness();
  await h.alerter.raise(webhookFailure);
  h.advance(6 * 60_000);
  assert.equal((await h.alerter.raise(webhookFailure)).sent, true);
});

test("outside production alerts are logged, not emailed", async () => {
  const h = harness({ deliveryEnabled: () => false });
  const out = await h.alerter.raise(webhookFailure);
  assert.deepEqual(out, { sent: false, reason: "delivery_disabled" });
  assert.equal(h.sent.length, 0);
  assert.ok(h.logs.some((l) => l.includes("not emailed outside production")));
});

test("a failing mail provider is reported but never throws", async () => {
  const h = harness({ send: async () => { throw new Error("gmail down"); } });
  const out = await h.alerter.raise(webhookFailure);
  assert.deepEqual(out, { sent: false, reason: "send_failed" });
  assert.ok(h.logs.some((l) => l.includes("failed to send")));
});

test("an empty recipient list disables sending", async () => {
  process.env.ARCHISIGN_ALERT_EMAILS = "";
  const h = harness();
  assert.equal((await h.alerter.raise(webhookFailure)).reason, "no_recipients");
  assert.equal(h.sent.length, 0);
});

test("integrity check: crashes, breaches and probe errors raise alerts; a clean run does not", async () => {
  const raised: AlertInput[] = [];
  const alert = async (a: AlertInput) => { raised.push(a); return { sent: true, reason: "sent" as const }; };

  await runIntegrityCheckWithAlerts(async () => ({ scanned: 10, breached: 0, probeErrors: 0, breachedEnvelopeIds: [] }), alert);
  assert.equal(raised.length, 0);

  await runIntegrityCheckWithAlerts(async () => { throw new Error("db unavailable"); }, alert);
  assert.equal(raised.at(-1)?.kind, "integrity_check");
  assert.match(raised.at(-1)!.summary, /stopped with an error: db unavailable/);

  await runIntegrityCheckWithAlerts(async () => ({ scanned: 10, breached: 2, probeErrors: 1, breachedEnvelopeIds: [4, 9] }), alert);
  assert.match(raised.at(-2)!.summary, /2 signed document\(s\) missing.*envelopes 4, 9/);
  assert.match(raised.at(-1)!.summary, /1 of 10 signed document\(s\) could not be checked/);
});

const emailCfg: EmailSettings = {
  registrationLine: "", footerText: "", firmName: "Firm", invitationBody: "", otpBody: "",
  completionBody: "", subjectPrefix: "Sign:",
};

test("a failed signer email raises a signer_email alert without the address and still fails the send", async () => {
  const original = { ...signerEmailDeps };
  const raised: AlertInput[] = [];
  signerEmailDeps.send = (async () => { throw new Error("quota exceeded"); }) as unknown as typeof signerEmailDeps.send;
  signerEmailDeps.alert = (a) => { raised.push(a); };
  try {
    await assert.rejects(
      sendSigningInvitation(
        { email: "client@example.com", fullName: "Client", accessToken: "tok" },
        { id: 31, subject: "Plans", externalRef: null, gmailThreadId: null },
        "https://archisign.example",
        emailCfg,
      ),
      /quota exceeded/,
    );
    assert.deepEqual(raised, [{ kind: "signer_email", summary: "invitation email failed for envelope 31" }]);

    raised.length = 0;
    await assert.rejects(
      sendOtpEmail({ email: "client@example.com", fullName: "Client", accessToken: "tok" }, "Plans", "123456", "https://archisign.example", emailCfg, 33),
    );
    assert.deepEqual(raised, [{ kind: "signer_email", summary: "verification code email failed for envelope 33" }]);
    assert.ok(raised.every((a) => !a.summary.includes("@") && !a.summary.includes("123456")), "no addresses or codes in alerts");
  } finally {
    Object.assign(signerEmailDeps, original);
  }
});

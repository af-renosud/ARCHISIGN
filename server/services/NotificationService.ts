import { sendEmail, getGmailProfile } from "../gmail";
import { downloadFile } from "../fileStorage";
import { storage } from "../storage";
import { buildSigningLink } from "./SecurityService";
import { raiseAlertInBackground } from "./AlertService";

export const RESEND_EMAIL_PROVIDER_TIMEOUT_MS = 60 * 1000;

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface EmailSettings {
  registrationLine: string;
  footerText: string;
  firmName: string;
  invitationBody: string;
  otpBody: string;
  completionBody: string;
  subjectPrefix: string;
}

export async function loadEmailSettings(): Promise<EmailSettings> {
  const allSettings = await storage.getAllSettings();
  const map: Record<string, string> = {};
  for (const s of allSettings) {
    map[s.key] = s.value;
  }
  return {
    registrationLine: map["email_registration_line"] || "INSCRIPTION \u00C0 L\u2019ORDRE DES ARCHITECTES OCCITANIE S24348",
    footerText: map["email_footer_text"] || "Powered by Archisign",
    firmName: map["firm_name"] || "Archisign",
    invitationBody: map["email_invitation_body"] || "You have been invited to review and sign the following document.",
    otpBody: map["email_otp_body"] || "Please use the verification code below to access the document. This code expires in 10 minutes.",
    completionBody: map["email_completion_body"] || "All parties have completed signing the document. The signed document is now available for download.",
    subjectPrefix: map["email_invitation_subject_prefix"] || "Signature Required:",
  };
}

export function wrapEmail(bodyContent: string, baseUrl: string, emailCfg: EmailSettings): string {
  const firmLogoUrl = `${baseUrl}/logo.png`;
  const platformLogoUrl = `${baseUrl}/archisign-platform-logo.png`;
  return `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff;">
      <div style="text-align: center; padding: 24px 0 16px 0; border-bottom: 1px solid #e2e8f0;">
        <img src="${firmLogoUrl}" alt="${emailCfg.firmName}" style="max-height: 48px; border-radius: 50%;" />
      </div>
      <div style="padding: 24px;">
        ${bodyContent}
      </div>
      <div style="border-top: 1px solid #e2e8f0; padding: 16px 24px; text-align: center;">
        <p style="color: #94a3b8; font-size: 11px; margin: 0 0 8px 0;">${emailCfg.registrationLine}</p>
        <div style="margin: 8px 0 4px 0;">
          <img src="${platformLogoUrl}" alt="Archisign" style="height: 20px; opacity: 0.6;" />
        </div>
        <p style="color: #b0b8c4; font-size: 10px; margin: 0;">${emailCfg.footerText}</p>
      </div>
    </div>
  `;
}

/** Seams for tests; production always uses the real sender and alerter. */
export const signerEmailDeps = {
  send: sendEmail,
  alert: raiseAlertInBackground,
};

type SignerEmailKind = "invitation" | "reminder" | "reply" | "verification code" | "signed copy";

/**
 * Sends an email to an external signer. A failure is reported to the office
 * admins as a rate-limited alert (envelope id and email type only, never the
 * address) and then rethrown so callers keep their existing failure handling.
 */
async function sendSignerEmail(
  kind: SignerEmailKind,
  envelopeId: number | undefined,
  ...args: Parameters<typeof sendEmail>
): Promise<Awaited<ReturnType<typeof sendEmail>>> {
  try {
    return await signerEmailDeps.send(...args);
  } catch (err) {
    signerEmailDeps.alert({
      kind: "signer_email",
      summary: `${kind} email failed for envelope ${envelopeId ?? "unknown"}`,
    });
    throw err;
  }
}

interface SignerInfo {
  email: string;
  fullName: string;
  accessToken: string;
}

interface EnvelopeInfo {
  id: number;
  subject: string;
  externalRef: string | null;
  message?: string | null;
  gmailThreadId: string | null;
}

// Shared "Message from the sender:" block, rendered only when a non-empty
// message is supplied. Used by both the first invitation (envelope.message)
// and the resend reminder (a transient per-resend note). Always HTML-escaped
// with line breaks preserved.
function renderSenderMessageBlock(message?: string | null): string {
  if (!message || !message.trim()) return "";
  return `
      <div style="margin: 16px 0;">
        <p style="margin: 0 0 4px 0; font-size: 13px; font-weight: 600; color: #475569;">Message from the sender:</p>
        <p style="margin: 0; white-space: pre-line;">${escapeHtml(message)}</p>
      </div>`;
}

export function buildInvitationBodyHtml(
  signer: Pick<SignerInfo, "fullName">,
  envelope: Pick<EnvelopeInfo, "subject" | "externalRef" | "message">,
  signingUrl: string,
  emailCfg: EmailSettings,
): string {
  return `
      <h2 style="color: #1e40af; margin-top: 0;">Document Ready for Signing</h2>
      <p>Dear ${escapeHtml(signer.fullName)},</p>
      <p>${emailCfg.invitationBody}</p>
      ${renderSenderMessageBlock(envelope.message)}
      <div style="background: #f8fafc; border-radius: 8px; padding: 16px; margin: 16px 0;">
        <p style="margin: 4px 0;"><strong>Subject:</strong> ${escapeHtml(envelope.subject)}</p>
        ${envelope.externalRef ? `<p style="margin: 4px 0;"><strong>Reference:</strong> ${escapeHtml(envelope.externalRef)}</p>` : ""}
      </div>
      <p>Please click the button below to verify your identity and review the document:</p>
      <a href="${signingUrl}" style="display: inline-block; background: #2563eb; color: white; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600;">Review & Sign Document</a>
      <p style="margin-top: 24px; color: #64748b; font-size: 12px;">This is a secure link. Do not share it with anyone.</p>
  `;
}

export function buildResendBodyHtml(
  signer: Pick<SignerInfo, "fullName">,
  envelope: Pick<EnvelopeInfo, "subject" | "externalRef">,
  signingUrl: string,
  customMessage?: string | null,
): string {
  return `
      <h2 style="color: #1e40af; margin-top: 0;">Reminder: Document Awaiting Your Signature</h2>
      <p>Dear ${escapeHtml(signer.fullName)},</p>
      <p>This is a reminder that a document is still awaiting your signature.</p>
      ${renderSenderMessageBlock(customMessage)}
      <div style="background: #f8fafc; border-radius: 8px; padding: 16px; margin: 16px 0;">
        <p style="margin: 4px 0;"><strong>Subject:</strong> ${escapeHtml(envelope.subject)}</p>
        ${envelope.externalRef ? `<p style="margin: 4px 0;"><strong>Reference:</strong> ${escapeHtml(envelope.externalRef)}</p>` : ""}
      </div>
      <p>Please click the button below to verify your identity and review the document:</p>
      <a href="${signingUrl}" style="display: inline-block; background: #2563eb; color: white; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 600;">Review & Sign Document</a>
      <p style="margin-top: 24px; color: #64748b; font-size: 12px;">This is a secure link. Do not share it with anyone.</p>
  `;
}

export async function sendSigningInvitation(
  signer: SignerInfo,
  envelope: EnvelopeInfo,
  baseUrl: string,
  emailCfg: EmailSettings,
): Promise<{ threadId?: string; messageId?: string }> {
  const signingUrl = buildSigningLink(baseUrl, signer.accessToken);
  const htmlBody = wrapEmail(
    buildInvitationBodyHtml(signer, envelope, signingUrl, emailCfg),
    baseUrl,
    emailCfg,
  );

  const result = await sendSignerEmail(
    "invitation",
    envelope.id,
    signer.email,
    `[${emailCfg.firmName}] ${emailCfg.subjectPrefix} ${envelope.subject}`,
    htmlBody,
  );

  return { threadId: result.threadId ?? undefined, messageId: result.id ?? undefined };
}

export async function sendResendInvitation(
  signer: SignerInfo,
  envelope: EnvelopeInfo,
  baseUrl: string,
  emailCfg: EmailSettings,
  customMessage?: string | null,
): Promise<void> {
  const signingUrl = buildSigningLink(baseUrl, signer.accessToken);
  const htmlBody = wrapEmail(
    buildResendBodyHtml(signer, envelope, signingUrl, customMessage),
    baseUrl,
    emailCfg,
  );

  await sendSignerEmail(
    "reminder",
    envelope.id,
    signer.email,
    `[${emailCfg.firmName}] Reminder: ${emailCfg.subjectPrefix} ${envelope.subject}`,
    htmlBody,
    envelope.gmailThreadId || undefined,
    undefined,
    { requestTimeoutMs: RESEND_EMAIL_PROVIDER_TIMEOUT_MS },
  );
}

export async function sendReplyNotification(
  signer: SignerInfo,
  envelope: EnvelopeInfo,
  message: string,
  baseUrl: string,
  emailCfg: EmailSettings,
): Promise<void> {
  const htmlBody = wrapEmail(`
      <h3 style="color: #1e40af; margin-top: 0;">Response from Architect</h3>
      <p>Dear ${escapeHtml(signer.fullName)},</p>
      <p>Regarding: <strong>${escapeHtml(envelope.subject)}</strong></p>
      <div style="background: #f8fafc; border-radius: 8px; padding: 16px; margin: 16px 0; white-space: pre-wrap;">${escapeHtml(message)}</div>
      <p>You may continue to <a href="${buildSigningLink(baseUrl, signer.accessToken)}">review and sign the document</a>.</p>
  `, baseUrl, emailCfg);

  await sendSignerEmail(
    "reply",
    envelope.id,
    signer.email,
    `Re: [${emailCfg.firmName}] ${envelope.subject}`,
    htmlBody,
    envelope.gmailThreadId || undefined,
  );
}

export async function sendOtpEmail(
  signer: SignerInfo,
  envelopeSubject: string,
  otp: string,
  baseUrl: string,
  emailCfg: EmailSettings,
  envelopeId?: number,
): Promise<void> {
  await sendSignerEmail(
    "verification code",
    envelopeId,
    signer.email,
    `[${emailCfg.firmName}] Your verification code: ${otp}`,
    wrapEmail(`
      <h2 style="color: #1e40af; margin-top: 0;">Verification Code</h2>
      <p>Dear ${escapeHtml(signer.fullName)},</p>
      <p>${emailCfg.otpBody}</p>
      <p>Your verification code for signing "${escapeHtml(envelopeSubject)}" is:</p>
      <div style="background: #f8fafc; border-radius: 8px; padding: 24px; margin: 16px 0; text-align: center;">
        <span style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #1e40af;">${otp}</span>
      </div>
      <p style="color: #64748b; font-size: 12px;">If you did not request this code, please ignore this email.</p>
    `, baseUrl, emailCfg),
  );
}

export async function sendQueryNotification(
  signer: { fullName: string; email: string },
  envelope: EnvelopeInfo,
  message: string,
  firmEmail: string,
  baseUrl: string,
  emailCfg: EmailSettings,
): Promise<void> {
  await sendEmail(
    firmEmail,
    `[${emailCfg.firmName} Query] ${envelope.subject} - from ${signer.fullName}`,
    wrapEmail(`
      <h2 style="color: #dc2626; margin-top: 0;">Clarification Request</h2>
      <div style="background: #fef2f2; border-radius: 8px; padding: 16px; margin: 16px 0;">
        <p style="margin: 4px 0;"><strong>Document:</strong> ${escapeHtml(envelope.subject)}</p>
        <p style="margin: 4px 0;"><strong>From:</strong> ${escapeHtml(signer.fullName)} (${escapeHtml(signer.email)})</p>
        ${envelope.externalRef ? `<p style="margin: 4px 0;"><strong>Reference:</strong> ${escapeHtml(envelope.externalRef)}</p>` : ""}
      </div>
      <h3>Query:</h3>
      <div style="background: #f8fafc; border-radius: 8px; padding: 16px; margin: 16px 0; white-space: pre-wrap;">${escapeHtml(message)}</div>
      <p style="color: #64748b; font-size: 12px;">Reply to this email or respond through the ${emailCfg.firmName} admin panel.</p>
    `, baseUrl, emailCfg),
    envelope.gmailThreadId || undefined,
  );
}

interface CompletionSigner {
  email: string;
  fullName: string;
  accessToken: string;
}

export const SIGNING_NOTIFICATION_EMAIL = "help@renosud.com";

type FirmNotificationDependencies = {
  send: typeof sendEmail;
  record: (event: Parameters<typeof storage.createAuditEvent>[0]) => Promise<unknown>;
};

// Office notifications are separate messages, not replies in signer invitation
// threads, so each signature and final completion can be identified separately.
export async function sendFirmSigningNotification(
  envelope: EnvelopeInfo,
  signers: Array<{ fullName: string; signedAt?: Date | null }>,
  baseUrl: string,
  emailCfg: EmailSettings,
  signedBy?: { fullName: string; email: string },
  attachments?: Array<{ filename: string; content: Buffer; mimeType: string }>,
  deps: FirmNotificationDependencies = {
    send: sendEmail,
    record: (event) => storage.createAuditEvent(event),
  },
): Promise<void> {
  const kind = signedBy ? "Signature confirmation" : "Completion confirmation";
  const recipient = SIGNING_NOTIFICATION_EMAIL;
  let delivered = false;
  let failure: string | undefined;
  try {
    const signedCount = signers.filter(s => s.signedAt != null).length;
    await deps.send(
      recipient,
      `[${emailCfg.firmName}] ${signedBy ? "Signature received" : "All signatures complete"}: ${envelope.subject}`,
      wrapEmail(`
        <h2 style="color: #16a34a; margin-top: 0;">${signedBy ? "Signature Received" : "All Signatures Collected"}</h2>
        <p><strong>Document:</strong> ${escapeHtml(envelope.subject)}</p>
        <p><strong>Envelope:</strong> #${envelope.id}</p>
        ${envelope.externalRef ? `<p><strong>Reference:</strong> ${escapeHtml(envelope.externalRef)}</p>` : ""}
        ${signedBy
          ? `<p><strong>Signed by:</strong> ${escapeHtml(signedBy.fullName)} (${escapeHtml(signedBy.email)})</p>
             <p>${signedCount} of ${signers.length} signers have signed.${signedCount < signers.length ? " Waiting for the remaining signatures." : " All signatures have now been collected; a separate completion confirmation will follow."}</p>`
          : `<p>${emailCfg.completionBody}</p><p>Signers: ${signers.map(s => escapeHtml(s.fullName)).join(", ")}</p>
             ${attachments?.length ? "<p>The signed document is attached.</p>" : ""}`}
        <p><a href="${escapeHtml(`${baseUrl}/envelopes/${envelope.id}`)}">View envelope in ArchiSign</a> (admin sign-in required)</p>
      `, baseUrl, emailCfg),
      undefined,
      attachments,
      { requestTimeoutMs: RESEND_EMAIL_PROVIDER_TIMEOUT_MS },
    );
    delivered = true;
  } catch (err) {
    failure = err instanceof Error ? err.message : "Email delivery failed";
    console.error(`${kind} failed for envelope ${envelope.id}:`, err);
  }
  // A mail failure must not undo a committed signature, but it must be visible
  // in the envelope's audit trail instead of being silently skipped.
  try {
    await deps.record({
      envelopeId: envelope.id,
      eventType: `${kind} email ${delivered ? "sent" : "failed"}`,
      actorEmail: recipient || null,
      ipAddress: null,
      metadata: JSON.stringify({
        signerEmail: signedBy?.email,
        error: failure,
      }),
    });
  } catch (err) {
    console.error(`Failed to record ${kind.toLowerCase()} outcome:`, err);
  }
}

export async function sendCompletionNotifications(
  envelope: EnvelopeInfo & { signedPdfUrl: string | null },
  signers: CompletionSigner[],
  baseUrl: string,
  emailCfg: EmailSettings,
): Promise<void> {
  let signedPdfAttachment: { filename: string; content: Buffer; mimeType: string } | null = null;
  if (envelope.signedPdfUrl) {
    try {
      const signedFile = await downloadFile(envelope.signedPdfUrl);
      if (signedFile) {
        signedPdfAttachment = {
          filename: `signed_${envelope.subject.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`,
          content: Buffer.from(signedFile.data),
          mimeType: "application/pdf",
        };
      }
    } catch (dlErr) {
      console.error("Failed to download signed PDF for email attachment:", dlErr);
    }
  }

  await sendFirmSigningNotification(
    envelope, signers, baseUrl, emailCfg, undefined,
    signedPdfAttachment ? [signedPdfAttachment] : undefined,
  );

  for (const s of signers) {
    try {
      const downloadUrl = `${baseUrl}/api/sign/${s.accessToken}/download`;
      await sendSignerEmail(
        "signed copy",
        envelope.id,
        s.email,
        `[${emailCfg.firmName}] Document signed: ${envelope.subject}`,
        wrapEmail(`
          <h2 style="color: #16a34a; margin-top: 0;">Document Successfully Signed</h2>
          <p>Dear ${escapeHtml(s.fullName)},</p>
          <p>${emailCfg.completionBody}</p>
          ${envelope.externalRef ? `<p><strong>Reference:</strong> ${escapeHtml(envelope.externalRef)}</p>` : ""}
          <p>${signedPdfAttachment ? "A signed copy of the document is attached to this email. You can also download it using the link below:" : "You can download the document using the link below:"}</p>
          <p style="margin: 16px 0;"><a href="${downloadUrl}" style="display: inline-block; padding: 10px 24px; background-color: #16a34a; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600;">Download Signed Document</a></p>
        `, baseUrl, emailCfg),
        envelope.gmailThreadId || undefined,
        signedPdfAttachment ? [signedPdfAttachment] : undefined,
      );
    } catch (err) {
      // Provider errors can contain recipient addresses; log only the internal ID.
      console.error(`Failed to send signed notification for envelope ${envelope.id}`);
    }
  }

}

export { getGmailProfile };

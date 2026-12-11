// Cold-start note: `googleapis` is one of the heaviest modules in the
// dependency tree (hundreds of ms of synchronous module evaluation). It is
// only needed when an email is actually sent or the Gmail profile is read,
// so it is lazy-loaded on first use instead of at boot.
type GoogleApis = typeof import('googleapis')['google'];
let googlePromise: Promise<GoogleApis> | null = null;
function getGoogle(): Promise<GoogleApis> {
  if (!googlePromise) {
    googlePromise = import('googleapis').then((m) => m.google);
  }
  return googlePromise;
}

import { isTestSandbox, sandboxSendEmail, SANDBOX_FIRM_EMAIL } from './testSandbox';

let connectionSettings: any;

async function getAccessToken() {
  if (connectionSettings && connectionSettings.settings.expires_at && new Date(connectionSettings.settings.expires_at).getTime() > Date.now()) {
    return connectionSettings.settings.access_token;
  }

  const hostname = process.env.REPLIT_CONNECTORS_HOSTNAME;
  const xReplitToken = process.env.REPL_IDENTITY
    ? 'repl ' + process.env.REPL_IDENTITY
    : process.env.WEB_REPL_RENEWAL
    ? 'depl ' + process.env.WEB_REPL_RENEWAL
    : null;

  if (!xReplitToken) {
    throw new Error('X_REPLIT_TOKEN not found for repl/depl');
  }

  connectionSettings = await fetch(
    'https://' + hostname + '/api/v2/connection?include_secrets=true&connector_names=google-mail',
    {
      headers: {
        'Accept': 'application/json',
        'X_REPLIT_TOKEN': xReplitToken
      }
    }
  ).then(res => res.json()).then(data => data.items?.[0]);

  const accessToken = connectionSettings?.settings?.access_token || connectionSettings.settings?.oauth?.credentials?.access_token;

  if (!connectionSettings || !accessToken) {
    throw new Error('Gmail not connected');
  }
  return accessToken;
}

export async function getUncachableGmailClient() {
  const [google, accessToken] = await Promise.all([getGoogle(), getAccessToken()]);
  const oauth2Client = new google.auth.OAuth2();
  oauth2Client.setCredentials({ access_token: accessToken });
  return google.gmail({ version: 'v1', auth: oauth2Client });
}

export interface SendEmailOptions {
  requestTimeoutMs?: number;
}

export async function sendEmail(
  to: string,
  subject: string,
  body: string,
  threadId?: string,
  attachments?: Array<{ filename: string; content: Buffer; mimeType: string }>,
  options: SendEmailOptions = {},
) {
  // Test sandbox (development/test only): record instead of sending.
  if (isTestSandbox()) return sandboxSendEmail(to, subject, threadId);

  const gmail = await getUncachableGmailClient();

  const boundary = 'boundary_' + Date.now();
  const rawParts: string[] = [];

  if (attachments && attachments.length > 0) {
    rawParts.push(
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      `To: ${to}`,
      `Subject: ${subject}`,
      '',
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      '',
      body,
    );

    for (const att of attachments) {
      rawParts.push(
        `--${boundary}`,
        `Content-Type: ${att.mimeType}; name="${att.filename}"`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${att.filename}"`,
        '',
        att.content.toString('base64'),
      );
    }
    rawParts.push(`--${boundary}--`);
  } else {
    rawParts.push(
      `Content-Type: text/html; charset=utf-8`,
      `To: ${to}`,
      `Subject: ${subject}`,
      '',
      body,
    );
  }

  const raw = Buffer.from(rawParts.join('\r\n'))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  const params: any = {
    userId: 'me',
    requestBody: { raw },
  };

  if (threadId) {
    params.requestBody.threadId = threadId;
  }

  const result = await gmail.users.messages.send(
    params,
    options.requestTimeoutMs ? { timeout: options.requestTimeoutMs } : undefined,
  );
  return result.data;
}

export async function getGmailProfile() {
  if (isTestSandbox()) return SANDBOX_FIRM_EMAIL;
  try {
    const gmail = await getUncachableGmailClient();
    const profile = await gmail.users.getProfile({ userId: 'me' });
    return profile.data.emailAddress;
  } catch {
    return null;
  }
}

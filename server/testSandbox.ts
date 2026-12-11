import { mkdir, readFile, rm, stat, writeFile, appendFile } from "fs/promises";
import path from "path";

/**
 * Test sandbox — lets the pre-publish gate and GitHub CI run the full app
 * without Replit Object Storage or the Gmail connector.
 *
 * Enabled only when ARCHISIGN_TEST_SANDBOX=1 AND NODE_ENV is development or
 * test. In that mode files are kept on local disk and outgoing emails are
 * written to a local outbox instead of being sent. It can never engage in
 * production.
 */
export function isTestSandbox(): boolean {
  return (
    process.env.ARCHISIGN_TEST_SANDBOX === "1" &&
    (process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test")
  );
}

function sandboxRoot(): string {
  return path.resolve(process.env.ARCHISIGN_TEST_STORAGE_DIR || "generated-artifacts/test-sandbox");
}

/** Resolve a stored object name inside the sandbox root, rejecting traversal. */
export function sandboxPath(area: "uploads" | "backups", fileName: string): string {
  if (!fileName || fileName.includes("..") || fileName.includes("/") || fileName.includes("\\")) {
    throw new Error("Invalid file name");
  }
  return path.join(sandboxRoot(), area, fileName);
}

export async function sandboxWrite(area: "uploads" | "backups", fileName: string, data: Buffer | string): Promise<void> {
  const target = sandboxPath(area, fileName);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, data);
}

export async function sandboxRead(area: "uploads" | "backups", fileName: string): Promise<Buffer | null> {
  try {
    return await readFile(sandboxPath(area, fileName));
  } catch {
    return null;
  }
}

export async function sandboxExists(area: "uploads" | "backups", fileName: string): Promise<boolean> {
  try {
    return (await stat(sandboxPath(area, fileName))).isFile();
  } catch {
    return false;
  }
}

export async function sandboxDelete(area: "uploads" | "backups", fileName: string): Promise<void> {
  try {
    await rm(sandboxPath(area, fileName), { force: true });
  } catch {
    // Ignore errors, matching Object Storage delete semantics.
  }
}

let sandboxMessageSeq = 0;

/**
 * Record an email in the sandbox outbox instead of sending it. Only the
 * recipient, subject and thread are stored (never the body), so the outbox
 * holds no signing links or one-time codes.
 */
export async function sandboxSendEmail(to: string, subject: string, threadId?: string): Promise<{ id: string; threadId: string }> {
  sandboxMessageSeq += 1;
  const id = `sandbox-${Date.now()}-${sandboxMessageSeq}`;
  const thread = threadId || `sandbox-thread-${id}`;
  const outbox = path.join(sandboxRoot(), "outbox.jsonl");
  await mkdir(path.dirname(outbox), { recursive: true });
  await appendFile(outbox, JSON.stringify({ id, threadId: thread, to, subject, at: new Date().toISOString() }) + "\n");
  return { id, threadId: thread };
}

export const SANDBOX_FIRM_EMAIL = "office@archisign.test";

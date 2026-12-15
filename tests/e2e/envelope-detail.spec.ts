import { test, expect } from "@playwright/test";
import { Pool } from "pg";
import { PDFDocument } from "pdf-lib";

// Covers the envelope detail page after it was split into header, banner,
// tab and dialog components: every tab renders, the placement-review banner
// shows its reasons, and the delete / remove-signer dialogs open and cancel
// without changing anything.

const BASE_URL = (process.env.E2E_BASE_URL || "http://localhost:5000").replace(/\/+$/, "");
const DB_URL = process.env.DATABASE_URL;
if (!DB_URL) throw new Error("DATABASE_URL env var must be set for E2E");
if (process.env.E2E_AUTH_BYPASS !== "1") {
  throw new Error("E2E_AUTH_BYPASS=1 must be set on the server for the envelope-detail spec");
}

interface SeededEnvelope {
  id: number;
  subject: string;
  signers: { id: number; fullName: string; email: string }[];
}

async function makePdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  page.drawText("Envelope detail fixture", { x: 50, y: 750, size: 20 });
  return Buffer.from(await doc.save());
}

async function seedDraftEnvelope(pool: Pool): Promise<SeededEnvelope> {
  const stamp = Date.now();
  const form = new FormData();
  form.append("subject", `Envelope detail ${stamp}`);
  form.append("signers", JSON.stringify([
    { fullName: "Detail Signer", email: `detail-signer-${stamp}@example.test` },
    { fullName: "Second Signer", email: `second-signer-${stamp}@example.test` },
  ]));
  form.append(
    "pdf",
    new Blob([new Uint8Array(await makePdfBytes())], { type: "application/pdf" }),
    "envelope-detail.pdf",
  );
  const createResponse = await fetch(`${BASE_URL}/api/envelopes`, { method: "POST", body: form });
  if (!createResponse.ok) {
    throw new Error(`Envelope seed failed: ${createResponse.status} ${await createResponse.text()}`);
  }
  const created = await createResponse.json() as { id: number };
  // Make it look like an ArchiDoc envelope waiting for placement review.
  await pool.query(
    `UPDATE envelopes
        SET origin = 'archidoc', placement_review_state = 'review_required', placement_reasons = $2
      WHERE id = $1`,
    [created.id, JSON.stringify([{ code: "anchor_missing", message: "E2E anchor reason" }])],
  );
  await pool.query(
    "INSERT INTO audit_events (envelope_id, event_type) VALUES ($1, 'E2E detail audit row')",
    [created.id],
  );
  const envelopeResponse = await fetch(`${BASE_URL}/api/envelopes/${created.id}`);
  if (!envelopeResponse.ok) {
    throw new Error(`Envelope fetch failed: ${envelopeResponse.status} ${await envelopeResponse.text()}`);
  }
  return await envelopeResponse.json() as SeededEnvelope;
}

test.describe("Envelope detail page", () => {
  let pool: Pool;

  test.beforeAll(() => {
    pool = new Pool({ connectionString: DB_URL });
  });

  test.afterAll(async () => {
    await pool.end();
  });

  test("tabs, placement banner and cancellable dialogs", async ({ page }) => {
    const envelope = await seedDraftEnvelope(pool);
    const signer = envelope.signers.find((s) => s.fullName === "Detail Signer")!;
    await page.goto(`/envelopes/${envelope.id}`);

    // Header
    await expect(page.getByTestId("text-envelope-subject")).toHaveText(envelope.subject);
    await expect(page.getByTestId("badge-envelope-detail-status")).toContainText("Draft");

    // Placement-review banner
    await expect(page.getByTestId("card-placement-review")).toBeVisible();
    await expect(page.getByTestId("text-placement-review-title")).toHaveText("Signature placement review required");
    await expect(page.getByTestId("list-placement-reasons")).toContainText("E2E anchor reason");
    await expect(page.getByTestId("text-placement-send-blocked")).toBeVisible();
    await expect(page.getByTestId("card-lineage")).toHaveCount(0);

    // Tabs
    await expect(page.getByTestId("tab-overview")).toHaveAttribute("data-state", "active");
    await page.getByTestId("tab-signers").click();
    await expect(page.getByTestId(`button-remove-signer-${signer.id}`)).toBeVisible();
    await page.getByTestId(`button-remove-signer-${signer.id}`).click();
    await expect(page.getByText(`Remove ${signer.fullName}?`)).toBeVisible();
    await page.getByTestId("button-cancel-remove-signer").click();
    await expect(page.getByText(`Remove ${signer.fullName}?`)).toHaveCount(0);

    await page.getByTestId("tab-communication").click();
    await expect(page.getByText("No communication yet")).toBeVisible();

    await page.getByTestId("tab-audit").click();
    await expect(page.getByText("E2E detail audit row")).toBeVisible();

    await page.getByTestId("tab-certificate").click();
    await expect(page.getByTestId("certificate-empty")).toBeVisible();

    // Delete dialog opens and cancels without deleting.
    await page.getByTestId("button-delete-envelope").click();
    await page.getByTestId("input-delete-reason").fill("not really");
    await page.getByTestId("button-cancel-delete").click();
    await expect(page.getByTestId("input-delete-reason")).toHaveCount(0);

    const after = await fetch(`${BASE_URL}/api/envelopes/${envelope.id}`);
    expect(after.status).toBe(200);
    const body = await after.json() as SeededEnvelope;
    expect(body.signers.map((s) => s.id).sort()).toEqual(envelope.signers.map((s) => s.id).sort());
  });
});

test("cancellation revokes an open signing session and keeps the audit record and dashboard status", async ({ page, context }) => {
  const pool = new Pool({ connectionString: DB_URL });
  const env = await seedDraftEnvelope(pool);
  const recipient = await context.newPage();
  try {
    await pool.query("UPDATE envelopes SET status='viewed', origin=null, webhook_url=null WHERE id=$1", [env.id]);
    const row = await pool.query("UPDATE signers SET otp_verified=true WHERE envelope_id=$1 RETURNING access_token", [env.id]);
    const link = `/sign/${row.rows[0].access_token}`;
    await recipient.goto(`${link}/document`);
    await expect(recipient.getByTestId("text-doc-subject")).toHaveText(env.subject);
    await page.goto(`/envelopes/${env.id}`);
    const action = page.getByTestId("button-cancel-envelope");
    await action.click();
    const confirm = page.getByRole("button", { name: "Confirm cancellation" });
    await expect(confirm).toBeDisabled();
    await page.getByRole("button", { name: "Keep active" }).click();
    await expect(page.getByTestId("button-resend-envelope")).toBeVisible();
    await action.click();
    await page.getByLabel("Reason for cancellation (required)").fill("Plans superseded");
    await confirm.click();
    await expect(page.getByTestId("badge-envelope-detail-status")).toHaveText("Cancelled");
    await expect(page.getByTestId("button-resend-envelope")).toHaveCount(0);
    await expect(action).toHaveCount(0);
    await page.getByTestId("tab-signers").click();
    await expect(page.getByText("Copy Link")).toHaveCount(0);
    await page.getByTestId("tab-audit").click();
    await expect(page.getByRole("tabpanel")).toContainText("Plans superseded");
    await page.getByTestId("button-status-void").click();
    await expect(page.getByTestId(`badge-envelope-status-${env.id}`)).toContainText("Cancelled");
    await recipient.bringToFront();
    await expect(recipient.getByText("Signing request cancelled")).toBeVisible({ timeout: 20000 });
    await expect(recipient.getByTestId("text-doc-subject")).toHaveCount(0);
    await recipient.goto(link);
    await expect(recipient.getByText("Signing request cancelled")).toBeVisible();
  } finally {
    await recipient.close();
    await pool.query("DELETE FROM envelopes WHERE id=$1", [env.id]);
    await pool.end();
  }
});

test("an uncertain partner dispatch warns the administrator before a manual send", async ({ page }) => {
  const pool = new Pool({ connectionString: DB_URL });
  const draft = await seedDraftEnvelope(pool);
  try {
    await pool.query("INSERT INTO audit_events (envelope_id, event_type) VALUES ($1, $2)",
      [draft.id, "API invitation delivery uncertain — check sent mail before retrying"]);
    await page.goto(`/envelopes/${draft.id}`);
    await expect(page.getByText("Invitation delivery is uncertain. Automatic retries are paused.")).toBeVisible();
    await expect(page.getByTestId("badge-envelope-detail-status")).toHaveText("Draft");
  } finally {
    await pool.query("DELETE FROM envelopes WHERE id=$1", [draft.id]);
    await pool.end();
  }
});

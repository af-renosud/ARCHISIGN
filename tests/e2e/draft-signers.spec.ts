import { test, expect } from "@playwright/test";
import { Pool } from "pg";
import { PDFDocument } from "pdf-lib";

const BASE_URL = (process.env.E2E_BASE_URL || "http://localhost:5000").replace(/\/+$/, "");
const DB_URL = process.env.DATABASE_URL;
if (!DB_URL) throw new Error("DATABASE_URL env var must be set for E2E");
if (process.env.E2E_AUTH_BYPASS !== "1") {
  throw new Error("E2E_AUTH_BYPASS=1 must be set on the server for the draft-signers spec");
}

async function makePdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]).drawText("Draft signers fixture", { x: 50, y: 750, size: 20 });
  return Buffer.from(await doc.save());
}

async function seedDraft(stamp: number) {
  const form = new FormData();
  form.append("subject", `Draft signers ${stamp}`);
  form.append("signaturePlacementMode", "admin_placed");
  form.append("signers", JSON.stringify([
    { fullName: "First Signer", email: `first-${stamp}@example.test` },
    { fullName: "Mistaken Signer", email: `mistaken-${stamp}@example.test` },
  ]));
  form.append("pdf", new Blob([new Uint8Array(await makePdfBytes())], { type: "application/pdf" }), "draft-signers.pdf");
  const res = await fetch(`${BASE_URL}/api/envelopes`, { method: "POST", body: form });
  if (!res.ok) throw new Error(`Envelope seed failed: ${res.status} ${await res.text()}`);
  return res.json() as Promise<{ id: number; signers: { id: number; fullName: string }[] }>;
}

test.describe("Draft signer management", () => {
  let pool: Pool;
  const envelopeIds: number[] = [];

  test.beforeAll(() => {
    pool = new Pool({ connectionString: DB_URL });
  });

  test.afterAll(async () => {
    if (envelopeIds.length) await pool.query("DELETE FROM envelopes WHERE id = ANY($1)", [envelopeIds]);
    await pool.end();
  });

  test("add and remove signers on a draft, then place fields for the new signer", async ({ page }) => {
    const stamp = Date.now();
    const envelope = await seedDraft(stamp);
    envelopeIds.push(envelope.id);
    const mistaken = envelope.signers.find((s) => s.fullName === "Mistaken Signer")!;
    const first = envelope.signers.find((s) => s.fullName === "First Signer")!;
    const fieldRes = await fetch(`${BASE_URL}/api/envelopes/${envelope.id}/annotations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signerId: mistaken.id, pageNumber: 1, xPos: 0.2, yPos: 0.2, type: "signature" }),
    });
    expect(fieldRes.ok).toBeTruthy();

    await page.goto(`${BASE_URL}/envelopes/${envelope.id}`);
    await page.getByTestId("tab-signers").click();

    // Add a brand-new signer through the shared contact picker.
    const newEmail = `added-${stamp}@example.test`;
    await page.getByTestId("button-open-add-signer").click();
    await page.getByTestId("add-signer-trigger").click();
    await page.getByTestId("add-signer-search").fill(newEmail);
    await page.getByTestId("add-signer-add-new").click();
    await page.getByTestId("add-signer-new-signer-name").fill(`Added Signer ${stamp}`);
    await page.getByTestId("add-signer-create-new-signer").click();
    await page.getByTestId("button-confirm-add-signer").click();
    await expect(page.getByTestId("card-add-signer")).toContainText("Signers can be added or removed");
    await expect(
      page.locator('[data-testid^="text-signer-name-"]', { hasText: `Added Signer ${stamp}` }),
    ).toBeVisible();

    // Remove the mistaken signer; their field goes with them.
    await page.getByTestId(`button-remove-signer-${mistaken.id}`).click();
    await expect(page.getByText(/fields placed for this signer will also be deleted/i)).toBeVisible();
    await page.getByTestId("button-confirm-remove-signer").click();
    await expect(page.getByTestId(`text-signer-name-${mistaken.id}`)).toHaveCount(0);
    const { rows: fieldRows } = await pool.query("SELECT id FROM annotations WHERE envelope_id = $1", [envelope.id]);
    expect(fieldRows).toHaveLength(0);

    const { rows: audit } = await pool.query(
      "SELECT event_type FROM audit_events WHERE envelope_id = $1 AND event_type IN ('Signer added', 'Signer removed')",
      [envelope.id],
    );
    expect(audit.map((r) => r.event_type).sort()).toEqual(["Signer added", "Signer removed"]);

    // The new signer is available in the field editor.
    await page.goto(`${BASE_URL}/envelopes/${envelope.id}/fields`);
    await page.getByTestId("select-signer").click();
    await expect(page.getByRole("option", { name: `Added Signer ${stamp}` })).toBeVisible();
    await expect(page.getByRole("option", { name: "Mistaken Signer" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Down to the last signer: the remove control is disabled.
    const { rows: added } = await pool.query("SELECT id FROM signers WHERE envelope_id = $1 AND email = $2", [envelope.id, newEmail]);
    const del = await fetch(`${BASE_URL}/api/envelopes/${envelope.id}/signers/${added[0].id}`, { method: "DELETE" });
    expect(del.ok).toBeTruthy();
    await page.goto(`${BASE_URL}/envelopes/${envelope.id}`);
    await page.getByTestId("tab-signers").click();
    await expect(page.getByTestId(`button-remove-signer-${first.id}`)).toBeDisabled();
  });

  test("controls are hidden once the envelope is no longer a draft", async ({ page }) => {
    const stamp = Date.now();
    const envelope = await seedDraft(stamp);
    envelopeIds.push(envelope.id);
    await pool.query("UPDATE envelopes SET status = 'sent' WHERE id = $1", [envelope.id]);
    await page.goto(`${BASE_URL}/envelopes/${envelope.id}`);
    await page.getByTestId("tab-signers").click();
    await expect(page.getByTestId(`text-signer-name-${envelope.signers[0].id}`)).toBeVisible();
    await expect(page.getByTestId("button-open-add-signer")).toHaveCount(0);
    await expect(page.getByTestId(`button-remove-signer-${envelope.signers[0].id}`)).toHaveCount(0);
  });
});

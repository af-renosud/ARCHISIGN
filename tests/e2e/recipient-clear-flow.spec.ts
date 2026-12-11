import { test, expect, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";

// Browser-only fixtures: all signer API requests intercepted; no envelope, mail or DB writes.
async function fixture(page: Page, options: { pages?: number; combined?: boolean; resumed?: number[]; allSigned?: boolean; progress?: { signed: number; total: number } } = {}) {
  const pages = options.pages ?? 3;
  const pdf = await PDFDocument.create();
  for (let i = 1; i <= pages; i++) pdf.addPage([595, 842]).drawText(`Review drawing ${i}`, { x: 50, y: 750 });
  const bytes = Buffer.from(await pdf.save());
  const data: any = {
    envelope: { id: 1, subject: "Synthetic project approval", status: "sent", originalPdfUrl: "/api/sign/fixture/original-pdf", signaturePlacementMode: "admin_placed", signedPdfUrl: null },
    signer: { id: 1, fullName: "Example Client", signedAt: null },
    totalPages: pages, initialed: options.resumed ?? [],
    placedFields: [
      { id: 1, type: "signature", pageNumber: 1, xPos: .1, yPos: .7, width: .4, height: .15, value: null },
      ...(options.combined ? [{ id: 2, type: "initial", pageNumber: pages, xPos: .8, yPos: .9, width: .08, height: .04, value: null }] : []),
    ],
    signingFlow: { reviewPageNumbers: Array.from({ length: pages - 1 }, (_, i) => i + 1), finalPageNumber: pages, finalPageInitialsRequired: !!options.combined, signaturePageNumbers: [1] },
    allSignersSigned: false,
    ...(options.progress ? { signerProgress: options.progress } : {}),
  };
  const calls: { initials: number[]; signs: any[]; failInitial: boolean; failSign: boolean; failDocument: boolean; data: any } = { initials: [], signs: [], failInitial: false, failSign: false, failDocument: false, data };
  await page.route("**/api/sign/fixture/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("original-pdf")) return route.fulfill({ contentType: "application/pdf", body: bytes });
    if (path.endsWith("/initial")) {
      const { pageNumber } = route.request().postDataJSON();
      if (calls.failInitial) return route.fulfill({ status: 503, json: { message: "Initials not saved. Try again." } });
      calls.initials.push(pageNumber); data.initialed.push(pageNumber);
      return route.fulfill({ json: { success: true, initialed: data.initialed } });
    }
    if (path.endsWith("/sign")) {
      calls.signs.push(route.request().postDataJSON());
      if (calls.failSign) return route.fulfill({ status: 503, json: { message: "Signature not saved. Try again." } });
      data.signer.signedAt = new Date().toISOString();
      data.allSignersSigned = !!options.allSigned;
      if (options.allSigned) data.envelope.signedPdfUrl = "/api/sign/fixture/download";
      return route.fulfill({ json: { success: true } });
    }
    if (path.endsWith("/query")) return route.fulfill({ json: { success: true } });
    if (path.endsWith("/document")) return calls.failDocument ? route.fulfill({ status: 503, json: { message: "Unavailable" } }) : route.fulfill({ json: data });
    return route.fulfill({ status: 404 });
  });
  await page.goto("/sign/fixture/document");
  return calls;
}

test("review advances once per page, combined final consent is explicit, locations are accurate", async ({ page }) => {
  const calls = await fixture(page, { combined: true });
  await expect(page.getByRole("button", { name: "Initial page & continue" })).toBeEnabled();
  await page.screenshot({ path: "test-results/recipient-review-desktop.png", fullPage: true });
  await expect(page.getByTestId("button-final-sign")).toHaveCount(0);
  for (let n = 1; n <= 2; n++) {
    await expect(page.getByTestId("text-page-indicator")).toHaveText(`Page ${n} of 3`);
    await page.getByRole("button", { name: "Initial page & continue" }).click();
  }
  await expect(page.getByTestId("text-page-indicator")).toHaveText("Page 3 of 3");
  await page.getByRole("button", { name: "Review & sign document" }).click();
  await expect(page.getByRole("dialog")).toContainText("I also consent to apply my initials");
  await expect(page.getByRole("dialog")).toContainText("Page 1 · all assigned signature fields");
  expect(calls.initials).toEqual([1, 2]);
  expect(calls.signs).toHaveLength(0);
  await page.getByRole("button", { name: "Initial & sign document" }).click();
  await expect(page.getByRole("heading", { name: "Your signature is complete" })).toBeVisible();
  expect(calls.signs).toEqual([{ acknowledgeFinalPage: true, combineFinalPageInitials: true }]);
  await expect(page.getByTestId("button-download-signed-pdf")).toHaveCount(0);
  await expect(page.getByText("No further action is needed from you.")).toBeVisible();
});

test("single-page mobile review uses keyboard consent and downloads only when everyone finished", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const calls = await fixture(page, { pages: 1, allSigned: true });
  const open = page.getByRole("button", { name: "Review & sign document" });
  await expect(open).toBeEnabled();
  await open.focus(); await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Agree & sign document" })).toBeVisible();
  await page.screenshot({ path: "test-results/recipient-consent-mobile.png", fullPage: true });
  expect(calls.signs).toHaveLength(0);
  await page.getByTestId("button-cancel-sign").click();
  expect(calls.signs).toHaveLength(0);
  await open.click();
  await page.getByRole("button", { name: "Agree & sign document" }).click();
  await expect(page.getByTestId("button-download-signed-pdf")).toBeVisible();
  expect(calls.initials).toEqual([]);
});

test("resumed review, failures and backward navigation retain progress", async ({ page }) => {
  const calls = await fixture(page, { resumed: [1] });
  await expect(page.getByTestId("text-page-indicator")).toHaveText("Page 2 of 3");
  calls.failInitial = true;
  await page.getByRole("button", { name: "Initial page & continue" }).click();
  await expect(page.getByRole("alert")).toContainText("Initials not saved");
  await expect(page.getByTestId("text-page-indicator")).toHaveText("Page 2 of 3");
  calls.failInitial = false;
  await page.getByRole("button", { name: "Initial page & continue" }).click();
  await page.getByTestId("button-prev-page").click();
  await expect(page.getByRole("button", { name: "Continue review" })).toBeEnabled();
  await page.getByRole("button", { name: "Continue review" }).click();
  await page.getByRole("button", { name: "Review & sign document" }).click();
  calls.failSign = true;
  await page.getByRole("button", { name: "Agree & sign document" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Signature not saved");
  await expect(page.getByRole("button", { name: "Agree & sign document" })).toBeEnabled();
  expect(calls.initials).toEqual([2]);
});

test("check document status reports signer progress and reveals the download once everyone has signed", async ({ page }) => {
  const calls = await fixture(page, { pages: 1, progress: { signed: 0, total: 2 } });
  await page.getByRole("button", { name: "Review & sign document" }).click();
  calls.data.signerProgress = { signed: 1, total: 2 };
  await page.getByRole("button", { name: "Agree & sign document" }).click();
  await expect(page.getByTestId("text-signer-progress")).toHaveText("1 of 2 signers have signed.");
  const check = page.getByTestId("button-check-status");
  await check.click();
  await expect(page.getByTestId("text-status-checked")).toContainText("Status checked at");
  await page.screenshot({ path: "test-results/recipient-status-check.png" });
  calls.failDocument = true;
  await check.click();
  await expect(page.getByTestId("text-status-checked")).toContainText("could not check the status");
  calls.failDocument = false;
  calls.data.signerProgress = { signed: 2, total: 2 };
  calls.data.allSignersSigned = true;
  calls.data.envelope.signedPdfUrl = "/api/sign/fixture/download";
  await check.click();
  await expect(page.getByTestId("button-download-signed-pdf")).toBeVisible();
});

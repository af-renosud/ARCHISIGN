import { test, expect } from "@playwright/test";
import { PDFDocument } from "pdf-lib";

const envelopes = Array.from({ length: 45 }, (_, i) => ({
  id: i + 1, subject: `Investigation Project ${i + 1}`, externalRef: "REF",
  message: "quotation", status: "signed", origin: "archidoc",
  createdAt: "2026-10-01T10:00:00Z", updatedAt: "2026-10-02T10:00:00Z",
  totalPages: 1, originalPdfUrl: "/fixture.pdf", signedPdfUrl: "/fixture.pdf",
  signaturePlacementMode: "fixed_bottom_centre",
  signers: [{ id: i + 1, fullName: "Spencer Livermore", email: "spencer@example.test", signedAt: "2026-10-02T10:00:00Z" }],
  communicationLogs: [], auditEvents: [],
}));

test.beforeEach(async ({ context }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Navigation test PDF");
  const bytes = Buffer.from(await pdf.save());
  await context.route("**/fixture.pdf", route => route.fulfill({ contentType: "application/pdf", body: bytes }));
  await context.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/user") return route.fulfill({ json: { id: "test", email: "test@renosud.com", firstName: "Test" } });
    if (path === "/api/envelopes") return route.fulfill({ json: envelopes });
    if (path.endsWith("/lineage")) return route.fulfill({ json: { chain: [], parent: null, continuations: [] } });
    if (/\/api\/envelopes\/\d+$/.test(path)) {
      const item = envelopes.find(e => e.id === Number(path.split("/").pop()));
      return route.fulfill(item ? { json: item } : { status: 404, json: { message: "Not found" } });
    }
    if (path.endsWith("/certificate.pdf")) return route.fulfill({ contentType: "application/pdf", body: bytes });
    return route.fulfill({ json: [] });
  });
});

test("all filters and scroll survive detail refresh, PDF viewing and repeated visits", async ({ page, context }) => {
  await page.goto("/?status=signed");
  await page.getByTestId("input-search-project").fill("Investigation");
  await page.getByTestId("input-search-partner").fill("Livermore");
  await page.getByTestId("input-search-general").fill("quotation");
  const listUrl = page.url();
  const row = page.getByTestId("row-envelope-30");
  await row.scrollIntoViewIfNeeded();
  const scrollTop = await page.getByTestId("dashboard-scroll").evaluate(el => el.scrollTop);
  expect(scrollTop).toBeGreaterThan(0);
  await row.click();
  await expect(page.getByTestId("button-back-detail")).toHaveText("Back to filtered list");
  await page.reload();
  await expect(page.getByTestId("button-back-detail")).toBeVisible();
  await page.screenshot({ path: "/tmp/dashboard-return-desktop.png" });
  const popupPromise = context.waitForEvent("page");
  await page.getByTestId("button-view-original-pdf").click();
  const popup = await popupPromise;
  await expect.poll(() => popup.url()).toContain("/fixture.pdf");
  // The browser's native PDF viewer/print dialog is outside app control.
  // Opening and closing its tab must not change the source page's context.
  await popup.close();
  const signedPopupPromise = context.waitForEvent("page");
  await page.getByTestId("button-view-signed-pdf").click();
  const signedPopup = await signedPopupPromise;
  await expect.poll(() => signedPopup.url()).toContain("/fixture.pdf");
  await signedPopup.close();
  await page.getByTestId("tab-certificate").click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("button-download-certificate").click();
  expect((await downloadPromise).suggestedFilename()).toBe("certificate_envelope_30.pdf");
  await page.getByTestId("button-back-detail").click();
  await expect(page).toHaveURL(listUrl);
  await expect(page.getByTestId("input-search-project")).toHaveValue("Investigation");
  await expect(page.getByTestId("input-search-partner")).toHaveValue("Livermore");
  await expect(page.getByTestId("input-search-general")).toHaveValue("quotation");
  await expect.poll(() => page.getByTestId("dashboard-scroll").evaluate(el => el.scrollTop)).toBeCloseTo(scrollTop, 0);
  await page.getByTestId("row-envelope-31").click();
  await page.goBack();
  await expect(page).toHaveURL(listUrl);
  await page.goForward();
  await expect(page.getByTestId("button-back-detail")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "/tmp/dashboard-return-mobile.png" });
  const bounds = await page.getByTestId("button-back-detail").boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await page.getByTestId("button-back-detail").click();
  await expect(page.getByTestId("input-search-partner")).toHaveValue("Livermore");
});

test("explicit status selections including none, clearing searches, and presets remain recoverable", async ({ page }) => {
  await page.goto("/?statuses=signed,viewed&partner=Livermore");
  await page.getByTestId("row-envelope-1").click();
  await page.getByTestId("button-back-detail").click();
  await expect(page.getByTestId("button-status-filter")).toContainText("2 statuses");
  await page.getByTestId("input-search-partner").fill("");
  await page.reload();
  await expect(page.getByTestId("input-search-partner")).toHaveValue("");
  await page.getByTestId("button-status-filter").click();
  await page.getByTestId("button-status-filter-none").click();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByTestId("button-status-filter")).toHaveText("No statuses");
  await expect(page.getByTestId("row-envelope-1")).toHaveCount(0);
  await page.getByTestId("button-status-filter").click();
  await page.getByTestId("button-status-filter-default").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("button-status-filter")).toHaveText("5 statuses");
  await page.getByTestId("card-stat-completed").click();
  await expect(page.getByTestId("row-envelope-1")).toBeVisible();
  await page.getByTestId("button-status-draft").click();
  await expect(page.getByTestId("row-envelope-1")).toHaveCount(0);
  await page.goBack();
  await expect(page.getByTestId("row-envelope-1")).toBeVisible();
});

test("direct and unsafe return links use the dashboard fallback; missing entries retain valid return context", async ({ page }) => {
  for (const suffix of ["", "?returnTo=https://evil.example", "?returnTo=//evil.example", "?returnTo=/envelopes/2"]) {
    await page.goto(`/envelopes/1${suffix}`);
    await expect(page.getByTestId("button-back-detail")).toHaveText("Back to dashboard");
    await page.getByTestId("button-back-detail").click();
    await expect(page).toHaveURL(/\/$/);
  }
  await page.goto(`/envelopes/999?${new URLSearchParams({ returnTo: "/?status=signed&partner=Livermore" })}`);
  await page.getByTestId("button-back-not-found").click();
  await expect(page.getByTestId("input-search-partner")).toHaveValue("Livermore");
});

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
  await page.getByRole("button", { name: "Original", exact: true }).click();
  await page.getByTestId("button-view-original-pdf").click();
  const popup = await popupPromise;
  await expect.poll(() => popup.url()).toContain("/fixture.pdf");
  // The browser's native PDF viewer/print dialog is outside app control.
  // Opening and closing its tab must not change the source page's context.
  await popup.close();
  const signedPopupPromise = context.waitForEvent("page");
  await page.getByRole("button", { name: "Signed", exact: true }).click();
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

test("compact reader loads on demand, renders real pages, preserves focus and fits mobile landscape PDFs", async ({ page, context }) => {
  const signedPdf = await PDFDocument.create();
  signedPdf.addPage([595, 842]).drawText("Signed approval: page one", { x: 40, y: 750 });
  signedPdf.addPage([842, 595]).drawText("Landscape plan: page two", { x: 40, y: 500 });
  signedPdf.addPage().drawText("Completion certificate: page three", { x: 40, y: 700 });
  const signedBody = Buffer.from(await signedPdf.save());
  const originalPdf = await PDFDocument.create();
  originalPdf.addPage([595, 842]).drawText("Original approval: page one", { x: 40, y: 750 });
  originalPdf.addPage([842, 595]).drawText("Original landscape plan: page two", { x: 40, y: 500 });
  originalPdf.addPage().drawText("Original attachment: page three", { x: 40, y: 700 });
  const originalBody = Buffer.from(await originalPdf.save());
  const requests: string[] = [];
  await context.route("**/*-reader.pdf", async route => {
    requests.push(route.request().url());
    await route.fulfill({
      contentType: "application/pdf",
      body: route.request().url().endsWith("/signed-reader.pdf") ? signedBody : originalBody,
    });
  });
  await context.route("**/api/envelopes/1", route => route.fulfill({ json: {
    ...envelopes[0], totalPages: 2, signedPdfUrl: "/signed-reader.pdf", originalPdfUrl: "/original-reader.pdf",
  } }));
  const runtimeErrors: string[] = [];
  page.on("pageerror", error => runtimeErrors.push(error.message));
  await page.goto("/envelopes/1?returnTo=%2F%3Fpartner%3DLivermore%26status%3Dsigned");
  await expect(page.getByTestId("button-read-document")).toHaveText("Read signed document");
  await expect(page.getByTestId("summary-envelope-id")).toHaveText("Envelope ID#1");
  expect(requests).toEqual([]);
  await expect(page.locator('iframe[title*="preview"]')).toHaveCount(0);
  await page.screenshot({ path: "/tmp/compact-document-desktop.png" });
  await page.getByTestId("button-read-document").click();
  const reader = page.getByTestId("document-reader");
  await expect(reader.locator(".dr-text-layer")).toContainText("Signed approval: page one");
  await expect(reader.getByText("Page 1 of 3", { exact: true })).toBeVisible();
  await expect(reader.getByRole("button", { name: "Previous page", exact: true })).toBeDisabled();
  await reader.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(reader.locator(".dr-text-layer")).toContainText("Landscape plan: page two");
  await reader.getByLabel("Reader zoom").selectOption("150");
  await expect(reader.locator(".dr-paper")).toHaveAttribute("aria-busy", "false");
  await page.keyboard.press("Escape");
  await expect(reader).toHaveCount(0);
  await expect(page.getByTestId("button-read-document")).toBeFocused();
  await page.getByTestId("button-read-document").click();
  await expect(reader.getByText("Page 2 of 3", { exact: true })).toBeVisible();
  await expect(reader.getByLabel("Reader zoom")).toHaveValue("150");
  await reader.getByRole("button", { name: "Original", exact: true }).click();
  await expect(reader.getByText("Page 1 of 3", { exact: true })).toBeVisible();
  await expect(reader.locator(".dr-text-layer")).toContainText("Original approval: page one");
  await expect(reader.locator(".dr-paper")).toHaveAttribute("aria-busy", "false");
  expect(requests.some(url => url.endsWith("/original-reader.pdf"))).toBe(true);
  const download = page.waitForEvent("download");
  await reader.getByRole("button", { name: "Download original PDF", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("envelope-1-original.pdf");
  await reader.getByRole("button", { name: "Signed", exact: true }).click();
  await reader.getByRole("button", { name: "Next page", exact: true }).click();
  await reader.getByLabel("Reader zoom").selectOption("fit");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(reader.locator(".dr-paper")).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => reader.locator(".dr-paper").evaluate(el => el.getBoundingClientRect().width)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "/tmp/compact-reader-mobile.png" });
  await reader.getByLabel("Reader zoom").selectOption("200");
  await expect(reader.locator(".dr-paper")).toHaveAttribute("aria-busy", "false");
  expect(await reader.locator(".dr-paper-area").evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 390)).toBe(true);
  await reader.getByRole("button", { name: "Close", exact: true }).click();
  await expect(reader).toHaveCount(0);
  await page.getByTestId("document-review-card").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "/tmp/compact-document-mobile.png" });
  await page.getByRole("button", { name: "View certificate details", exact: true }).click();
  await expect(page.getByTestId("tab-certificate")).toHaveAttribute("data-state", "active");
  await expect(page.getByTestId("tab-certificate")).toBeFocused();
  await page.getByTestId("button-back-detail").click();
  await expect(page.getByTestId("input-search-partner")).toHaveValue("Livermore");
  expect(runtimeErrors).toEqual([]);
});

test("reader reports load failures, retries, and handles original-only and missing files", async ({ page, context }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Recovered original document");
  const body = Buffer.from(await pdf.save());
  let failed = true;
  let hasFile = true;
  await context.route("**/api/envelopes/1", route => route.fulfill({ json: {
    ...envelopes[0], signedPdfUrl: null, originalPdfUrl: hasFile ? "/retry-reader.pdf" : null,
  } }));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await context.route("**/retry-reader.pdf", async route => {
    await gate;
    await route.fulfill(failed ? { status: 503, body: "Unavailable" } : { contentType: "application/pdf", body });
  });
  await page.goto("/envelopes/1");
  await expect(page.getByTestId("button-read-document")).toHaveText("Read original document");
  await expect(page.getByRole("button", { name: "Signed", exact: true })).toHaveCount(0);
  await page.getByTestId("button-read-document").click();
  const reader = page.getByTestId("document-reader");
  await expect(reader.getByRole("status")).toBeVisible();
  release();
  await expect(reader.getByRole("alert")).toContainText("Document preview unavailable");
  await expect(reader.getByRole("alert")).toContainText("HTTP 503");
  await expect(reader.getByTestId("button-view-original-pdf")).toBeVisible();
  failed = false;
  await reader.getByRole("button", { name: "Retry preview", exact: true }).click();
  await expect(reader.locator(".dr-text-layer")).toContainText("Recovered original document");
  await page.keyboard.press("Escape");
  hasFile = false;
  await page.reload();
  await expect(page.getByTestId("document-review-card")).toContainText("No document available");
  await expect(page.getByTestId("button-read-document")).toHaveCount(0);
  await expect(page.getByTestId("button-back-detail")).toBeVisible();
});

test("reader explains denied access, missing files and non-PDF responses instead of hiding the cause", async ({ page, context }) => {
  let status = 401;
  await context.route("**/fixture.pdf", route => route.fulfill({
    status, contentType: "text/html", body: "<html>Not a PDF</html>",
  }));
  await page.goto("/envelopes/1");
  await page.getByTestId("button-read-document").click();
  const reader = page.getByTestId("document-reader");
  await expect(reader.getByRole("alert")).toContainText("session has expired or access was denied");
  for (const [code, message] of [
    [404, "PDF file could not be found"],
    [200, "server returned something other than a PDF"],
  ] as const) {
    status = code;
    await reader.getByRole("button", { name: "Retry preview", exact: true }).click();
    await expect(reader.getByRole("alert")).toContainText(message);
    await expect(reader.getByTestId("button-view-signed-pdf")).toBeVisible();
  }
  await page.screenshot({ path: "/tmp/pdf-reader-specific-error.png" });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("button-read-document")).toBeFocused();
});

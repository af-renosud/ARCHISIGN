// Run from the repository root. Uses the already-installed root pdf-lib.
const { PDFDocument, StandardFonts, rgb } = require("pdf-lib");
const { mkdirSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");

(async () => {
  const pdf = await PDFDocument.create();
  pdf.setTitle("DEMO - Fictional document review sample");
  pdf.setAuthor("Demo generator");
  pdf.setSubject("Synthetic sample only. No real customer or signature data.");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const sections = [
    ["DEMO DOCUMENT", "Fictional sample approval", "Reference: DEMO-2026-001"],
    ["DEMO SCOPE", "Sample item A: review the example layout.", "Sample item B: confirm the fictional schedule."],
    ["DEMO APPROVAL", "Example signature: DEMO ONLY (not legally signed)", "This page contains no real personal information."],
  ];
  sections.forEach((lines, index) => {
    const page = pdf.addPage([595.28, 841.89]);
    page.drawText("DEMO - NOT A LIVE ACCOUNT", {
      x: 48, y: 780, size: 12, font: bold, color: rgb(.2, .2, .2),
    });
    lines.forEach((line, row) => page.drawText(line, {
      x: 48, y: 700 - row * 36, size: row === 0 ? 22 : 13,
      font: row === 0 ? bold : font, color: rgb(.1, .1, .1),
    }));
    page.drawText(`Synthetic document | Page ${index + 1} of 3`, {
      x: 48, y: 48, size: 10, font,
    });
  });
  const directory = resolve("artifacts/mockup-sandbox/public/documents");
  mkdirSync(directory, { recursive: true });
  writeFileSync(resolve(directory, "document-review-demo.pdf"), await pdf.save());
  console.log("Generated public/documents/document-review-demo.pdf (3 synthetic pages)");
})().catch((error) => { console.error(error); process.exitCode = 1; });

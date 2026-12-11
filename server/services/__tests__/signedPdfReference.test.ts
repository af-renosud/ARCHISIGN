/**
 * Known-good signed-PDF regression suite.
 *
 * Stamps the reference envelopes with the current code and compares them with
 * the stored expected results: page counts, stamped-field geometry (within
 * GEOMETRY_TOLERANCE_PT), certificate text, hash bindings and rendered page
 * images. Intentional output changes must be accepted with
 * `./scripts/update-pdf-references.sh`, which rewrites the stored references.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import {
  buildReferenceOutputs,
  certificateCompactText,
  compareBodyGeometry,
  compareImages,
  decodePng,
  DIFF_OUTPUT_DIR,
  extractFacts,
  FIXTURE_DIR,
  MAX_CHANGED_PIXEL_RATIO,
  REFERENCE_CASE_NAMES,
  renderPages,
  sha256,
  UPDATE_REFERENCES,
  type ReferenceCaseName,
  type ReferenceFacts,
  type ReferenceOutput,
} from "./helpers/signedPdfReference";

const REGENERATE_HINT = "If this change is intentional, run ./scripts/update-pdf-references.sh and commit the updated references.";

let outputs: Map<ReferenceCaseName, ReferenceOutput>;
const facts = new Map<ReferenceCaseName, ReferenceFacts>();

before(async () => {
  outputs = await buildReferenceOutputs();
  for (const name of REFERENCE_CASE_NAMES) facts.set(name, await extractFacts(outputs.get(name)!));
  if (UPDATE_REFERENCES) {
    for (const name of REFERENCE_CASE_NAMES) {
      const dir = path.join(FIXTURE_DIR, name);
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "expected.json"), JSON.stringify(facts.get(name), null, 2) + "\n");
      const pages = await renderPages(outputs.get(name)!.signedPdfBytes, facts.get(name)!.bodyPages);
      for (let i = 0; i < pages.length; i++) {
        await writeFile(path.join(dir, `page-${i + 1}.png`), pages[i].png);
      }
    }
  }
});

async function expectedFacts(name: ReferenceCaseName): Promise<ReferenceFacts> {
  const file = path.join(FIXTURE_DIR, name, "expected.json");
  assert.ok(existsSync(file), `missing reference ${file}. ${REGENERATE_HINT}`);
  return JSON.parse(await readFile(file, "utf8")) as ReferenceFacts;
}

test("stamping is deterministic in the frozen reference environment", async () => {
  const again = await buildReferenceOutputs();
  for (const name of REFERENCE_CASE_NAMES) {
    assert.equal(
      sha256(again.get(name)!.signedPdfBytes),
      sha256(outputs.get(name)!.signedPdfBytes),
      `${name}: two stamping runs produced different bytes; the reference comparison would be unreliable`,
    );
  }
});

for (const name of REFERENCE_CASE_NAMES) {
  test(`${name}: page counts and certificate marker match the reference`, async () => {
    const expected = await expectedFacts(name);
    const actual = facts.get(name)!;
    assert.equal(actual.pageCount, expected.pageCount, `total pages. ${REGENERATE_HINT}`);
    assert.equal(actual.bodyPages, expected.bodyPages, "signed body pages");
    assert.equal(actual.certificatePages, expected.certificatePages, `certificate pages. ${REGENERATE_HINT}`);
    assert.equal(actual.keywords, expected.keywords, "certificate marker keywords");
    assert.equal(actual.bodyPages, outputs.get(name)!.bodyPages, "stamping must not add or remove body pages");
  });

  test(`${name}: stamped field geometry is within tolerance of the reference`, async () => {
    const expected = await expectedFacts(name);
    const problems = compareBodyGeometry(facts.get(name)!.body, expected.body);
    assert.deepEqual(problems, [], `${name} geometry drifted:\n${problems.join("\n")}\n${REGENERATE_HINT}`);
  });

  test(`${name}: certificate contents match the reference`, async () => {
    const expected = await expectedFacts(name);
    const actual = facts.get(name)!;
    assert.equal(actual.certificateText.length, expected.certificateText.length, "certificate page count");
    for (let i = 0; i < expected.certificateText.length; i++) {
      assert.equal(actual.certificateText[i], expected.certificateText[i], `${name} certificate page ${i + 1} text changed. ${REGENERATE_HINT}`);
    }
  });

  test(`${name}: document hash is bound to the marker and printed on the certificate`, async () => {
    const output = outputs.get(name)!;
    const actual = facts.get(name)!;
    assert.match(output.documentHash, /^[0-9a-f]{64}$/);
    const keywords = String((await PDFDocument.load(output.signedPdfBytes)).getKeywords() ?? "");
    assert.ok(keywords.includes(`hash:${output.documentHash}`), "marker carries the document hash");
    assert.ok(keywords.includes(`envelope:${output.envelopeId}`), "marker carries the envelope id");
    const pages = await certificateCompactText(output.signedPdfBytes, actual.certificatePages);
    assert.ok(pages.join("").includes(output.documentHash), "certificate prints the full document hash");
    const shortForm = output.documentHash.slice(0, 23) + "…";
    pages.forEach((text, i) => assert.ok(text.includes(`doc-hash${shortForm}`), `certificate page ${i + 1} footer carries the hash`));
    if (output.parentDocumentHash) {
      assert.ok(pages.join("").includes(output.parentDocumentHash), "continuation certificate pins the parent hash");
    }
  });

  test(`${name}: rendered pages match the reference images`, async () => {
    const expected = await expectedFacts(name);
    const rendered = await renderPages(outputs.get(name)!.signedPdfBytes, facts.get(name)!.bodyPages);
    assert.equal(rendered.length, expected.pageCount, "rendered page count");
    const failures: string[] = [];
    for (let i = 0; i < rendered.length; i++) {
      const file = path.join(FIXTURE_DIR, name, `page-${i + 1}.png`);
      assert.ok(existsSync(file), `missing reference image ${file}. ${REGENERATE_HINT}`);
      const diff = await compareImages(rendered[i], await decodePng(await readFile(file)));
      if (diff.ratio > MAX_CHANGED_PIXEL_RATIO) {
        await mkdir(DIFF_OUTPUT_DIR, { recursive: true });
        const base = path.join(DIFF_OUTPUT_DIR, `${name}-page-${i + 1}`);
        await writeFile(`${base}-actual.png`, rendered[i].png);
        if (diff.diffPng) await writeFile(`${base}-diff.png`, diff.diffPng);
        failures.push(`page ${i + 1}: ${(diff.ratio * 100).toFixed(2)}% of pixels changed (see ${base}-*.png)`);
      }
    }
    assert.deepEqual(failures, [], `${name} rendering changed:\n${failures.join("\n")}\n${REGENERATE_HINT}`);
  });
}

test("continuation chain keeps the parent's stamped signature and drops the parent certificate", async () => {
  const parent = facts.get("single-signer")!;
  const child = facts.get("continuation-chain")!;
  assert.equal(child.bodyPages, parent.bodyPages, "child body has exactly the parent's signed pages");
  const parentStrings = parent.body[0].texts.map((t) => t.str);
  const childStrings = child.body[0].texts.map((t) => t.str);
  for (const s of parentStrings) assert.ok(childStrings.includes(s), `parent stamp text kept: ${s}`);
  assert.ok(childStrings.includes("Grace Hopper"), "child signature stamped");
  assert.ok(!childStrings.some((s) => s.includes("Certificate of Completion")), "no parent certificate in the child body");
});

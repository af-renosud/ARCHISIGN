import { test } from "node:test";
import assert from "node:assert/strict";
import { completedInitialPages, signingConsentError, signingFlow } from "../SigningFlowService";

const field = (pageNumber: number, value: string | null = "AB", placed = true) =>
  ({ pageNumber, value, placed, type: "initial" });
const consent = { acknowledgeFinalPage: true, combineFinalPageInitials: true };

test("empty, whitespace, unplaced, invalid and duplicate templates are not completed reviews", () => {
  assert.deepEqual(completedInitialPages([
    field(1), field(1), field(2, null), field(2, ""), field(2, " "), field(2, "AB", false),
    field(0), field(4), field(1.5),
  ], 3), [1]);
});
test("one-page document needs consent but not a synthetic initial", () => {
  assert.ok(signingConsentError([], 1, {}));
  assert.equal(signingConsentError([], 1, consent), null);
  assert.deepEqual(signingFlow([], 1).reviewPageNumbers, []);
});
test("every preceding page must have actual evidence, regardless of template count", () => {
  assert.ok(signingConsentError([field(1), field(2, null), field(3)], 3, consent));
  assert.ok(signingConsentError([field(1), field(1), field(3)], 3, consent));
  assert.equal(signingConsentError([field(1), field(2)], 3, consent), null);
});
test("final-page explicit initials require combined consent; completed evidence is retained", () => {
  const fields = [field(1), field(2, null)];
  assert.equal(signingFlow(fields, 2).finalPageInitialsRequired, true);
  assert.ok(signingConsentError(fields, 2, { acknowledgeFinalPage: true }));
  assert.equal(signingConsentError(fields, 2, consent), null);
  assert.equal(signingConsentError([field(1), field(2)], 2, {}), null);
});
test("actual signature pages can precede the final page and have multiple locations", () => {
  assert.deepEqual(signingFlow([
    { ...field(1, null), type: "signature" },
    { ...field(1, null), type: "signature" },
    { ...field(2, null), type: "signature" },
  ], 4).signaturePageNumbers, [1, 2]);
});

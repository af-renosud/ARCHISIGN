import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyStatements, compareCatalogs, type Catalog } from "../../scripts/schema-preview-lib";

test("push statements: destructive ones are flagged with stable keys", () => {
  const f = classifyStatements([
    'DROP TABLE "legacy_things" CASCADE;',
    'ALTER TABLE "envelopes" DROP COLUMN "old_flag";',
    'ALTER TABLE "public"."signers" ALTER COLUMN "email" SET DATA TYPE varchar(50);',
    'ALTER TABLE "signers" ALTER COLUMN "full_name" SET NOT NULL;',
    'DROP TYPE "public"."old_enum";',
    'ALTER TABLE "envelopes" ADD COLUMN "note" text;',
    'CREATE INDEX "x_idx" ON "envelopes" ("subject");',
  ]);
  assert.deepEqual(
    f.map((x) => [x.key, x.destructive]),
    [
      ["drop-table:legacy_things", true],
      ["drop-column:envelopes.old_flag", true],
      ["change-type:signers.email", true],
      ["set-not-null:signers.full_name", true],
      ["drop-enum:old_enum", true],
      [f[5].key, false],
      [f[6].key, false],
    ],
  );
});

const base: Catalog = {
  columns: [
    { table: "envelopes", column: "id", type: "integer", nullable: false },
    { table: "envelopes", column: "note", type: "text", nullable: true },
    { table: "old", column: "id", type: "integer", nullable: false },
  ],
  enums: [
    { name: "envelope_status", value: "draft" },
    { name: "envelope_status", value: "legacy" },
  ],
};

test("catalog comparison: production-only objects are destructive, additions safe", () => {
  const dev: Catalog = {
    columns: [
      { table: "envelopes", column: "id", type: "bigint", nullable: false },
      { table: "envelopes", column: "added", type: "text", nullable: true },
      { table: "fresh", column: "id", type: "integer", nullable: false },
    ],
    enums: [
      { name: "envelope_status", value: "draft" },
      { name: "envelope_status", value: "void" },
    ],
  };
  const byKey = Object.fromEntries(compareCatalogs(base, dev).map((f) => [f.key, f.destructive]));
  assert.equal(byKey["drop-table:old"], true);
  assert.equal(byKey["drop-column:envelopes.note"], true);
  assert.equal(byKey["change-type:envelopes.id"], true);
  assert.equal(byKey["drop-enum-value:envelope_status.legacy"], true);
  assert.equal(byKey["add-column:envelopes.added"], false);
  assert.equal(byKey["add-table:fresh"], false);
  assert.equal(byKey["add-enum-value:envelope_status.void"], false);
  assert.equal(byKey["drop-column:old.id"], undefined, "columns of a dropped table are reported once, as the table");
});

test("catalog comparison: identical catalogs produce no findings; tightening nullability is destructive", () => {
  assert.deepEqual(compareCatalogs(base, base), []);
  const tightened: Catalog = {
    ...base,
    columns: base.columns.map((c) => (c.column === "note" ? { ...c, nullable: false } : c)),
  };
  const f = compareCatalogs(base, tightened);
  assert.deepEqual(f.map((x) => [x.key, x.destructive]), [["set-not-null:envelopes.note", true]]);
});

// Pure helpers for scripts/schema-preview.ts (unit-tested in
// server/__tests__/schemaPreview.test.ts).

export interface Finding {
  key: string;
  detail: string;
  destructive: boolean;
}

export interface Catalog {
  columns: Array<{ table: string; column: string; type: string; nullable: boolean }>;
  enums: Array<{ name: string; value: string }>;
}

const ident = String.raw`"?([A-Za-z0-9_]+)"?(?:\."?([A-Za-z0-9_]+)"?)?`;
const tableName = (m: RegExpMatchArray) => m[2] ?? m[1];

/** Classify SQL statements produced by a drizzle push plan. */
export function classifyStatements(statements: string[]): Finding[] {
  const out: Finding[] = [];
  for (const raw of statements) {
    const s = raw.replace(/\s+/g, " ").trim();
    let m: RegExpMatchArray | null;
    if ((m = s.match(new RegExp(`^DROP TABLE (?:IF EXISTS )?${ident}`, "i")))) {
      out.push({ key: `drop-table:${tableName(m)}`, detail: s, destructive: true });
    } else if ((m = s.match(new RegExp(`^ALTER TABLE ${ident} DROP COLUMN (?:IF EXISTS )?"?([A-Za-z0-9_]+)"?`, "i")))) {
      out.push({ key: `drop-column:${tableName(m)}.${m[3]}`, detail: s, destructive: true });
    } else if ((m = s.match(new RegExp(`^ALTER TABLE ${ident} ALTER COLUMN "?([A-Za-z0-9_]+)"? SET DATA TYPE`, "i")))) {
      out.push({ key: `change-type:${tableName(m)}.${m[3]}`, detail: s, destructive: true });
    } else if ((m = s.match(new RegExp(`^ALTER TABLE ${ident} ALTER COLUMN "?([A-Za-z0-9_]+)"? SET NOT NULL`, "i")))) {
      out.push({ key: `set-not-null:${tableName(m)}.${m[3]}`, detail: s, destructive: true });
    } else if ((m = s.match(new RegExp(`^DROP TYPE (?:IF EXISTS )?${ident}`, "i")))) {
      out.push({ key: `drop-enum:${tableName(m)}`, detail: s, destructive: true });
    } else if (/^TRUNCATE\b/i.test(s) || /^DELETE\b/i.test(s)) {
      out.push({ key: `data-delete:${s.slice(0, 60)}`, detail: s, destructive: true });
    } else {
      out.push({ key: `change:${s.slice(0, 60)}`, detail: s, destructive: false });
    }
  }
  return out;
}

/**
 * Compare a production catalog with the development catalog that publishing
 * would make production match. Missing in development = dropped on publish.
 */
export function compareCatalogs(prod: Catalog, dev: Catalog): Finding[] {
  const out: Finding[] = [];
  const devCols = new Map(dev.columns.map((c) => [`${c.table}.${c.column}`, c]));
  const prodCols = new Map(prod.columns.map((c) => [`${c.table}.${c.column}`, c]));
  const devTables = new Set(dev.columns.map((c) => c.table));
  const prodTables = new Set(prod.columns.map((c) => c.table));

  for (const t of Array.from(prodTables)) {
    if (!devTables.has(t)) out.push({ key: `drop-table:${t}`, detail: `table ${t} exists in production only`, destructive: true });
  }
  for (const [k, p] of Array.from(prodCols)) {
    if (!devTables.has(p.table)) continue;
    const d = devCols.get(k);
    if (!d) {
      out.push({ key: `drop-column:${k}`, detail: `column ${k} exists in production only`, destructive: true });
      continue;
    }
    if (d.type !== p.type) out.push({ key: `change-type:${k}`, detail: `${p.type} -> ${d.type}`, destructive: true });
    if (p.nullable && !d.nullable) out.push({ key: `set-not-null:${k}`, detail: "nullable -> NOT NULL", destructive: true });
    if (!p.nullable && d.nullable) out.push({ key: `drop-not-null:${k}`, detail: "NOT NULL -> nullable", destructive: false });
  }
  for (const t of Array.from(devTables)) {
    if (!prodTables.has(t)) out.push({ key: `add-table:${t}`, detail: `new table ${t}`, destructive: false });
  }
  for (const [k, d] of Array.from(devCols)) {
    if (prodTables.has(d.table) && !prodCols.has(k)) {
      out.push({
        key: `add-column:${k}`,
        detail: d.nullable ? "new nullable column" : "new NOT NULL column (needs a default if rows exist)",
        destructive: false,
      });
    }
  }
  const devEnum = new Set(dev.enums.map((e) => `${e.name}.${e.value}`));
  const prodEnum = new Set(prod.enums.map((e) => `${e.name}.${e.value}`));
  for (const e of Array.from(prodEnum)) {
    if (!devEnum.has(e)) out.push({ key: `drop-enum-value:${e}`, detail: `enum value ${e} exists in production only`, destructive: true });
  }
  for (const e of Array.from(devEnum)) {
    if (!prodEnum.has(e)) out.push({ key: `add-enum-value:${e}`, detail: `new enum value ${e}`, destructive: false });
  }
  return out;
}

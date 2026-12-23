// Small builders for transaction writes. Identifiers are checked against a strict pattern (they come
// from engine code, never from clients, but a typo should fail loudly rather than build odd SQL), and
// values are encoded for node:sqlite: booleans → 0/1, objects and arrays → JSON text.
import type { SqlValue, Write } from "./messages.ts";

type CellValue = SqlValue | boolean | object | undefined;
export type RowInput = Readonly<Record<string, CellValue>>;

const IDENT = /^[a-z_][a-z0-9_]*$/;

function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`not a valid SQL identifier: ${JSON.stringify(name)}`);
  return name;
}

function encodeValue(v: CellValue): SqlValue {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof Uint8Array) return v;
  if (typeof v === "object") return JSON.stringify(v);
  return v;
}

/** Tables whose `doc` is computed: a new one goes in `body`, and upkeep packs it (schema v17). */
export const PACKED_TABLES = ["items", "turns", "receipts"] as const;
const inBody = (table: string, column: string) =>
  column === "doc" && (PACKED_TABLES as readonly string[]).includes(table);

function defined(row: RowInput): [string, CellValue][] {
  const entries = Object.entries(row).filter(([, v]) => v !== undefined);
  if (entries.length === 0) throw new Error("row has no columns");
  return entries;
}

function whereClause(where: RowInput): { sql: string; params: SqlValue[] } {
  const parts: string[] = [];
  const params: SqlValue[] = [];
  for (const [k, v] of defined(where)) {
    if (v === null) {
      parts.push(`${ident(k)} IS NULL`);
    } else {
      parts.push(`${ident(k)} = ?`);
      params.push(encodeValue(v));
    }
  }
  return { sql: parts.join(" AND "), params };
}

export function insertRow(table: string, row: RowInput): Write {
  const cols = defined(row);
  const names = cols.map(([k]) => (inBody(table, k) ? "body" : ident(k)));
  return {
    sql: `INSERT INTO ${ident(table)} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    params: cols.map(([, v]) => encodeValue(v)),
    expectChanges: 1,
  };
}

/** Insert, or replace every given column of the row that has the same `key` columns. */
export function upsertRow(table: string, row: RowInput, key: readonly string[]): Write {
  const cols = defined(row);
  const updates = cols.filter(([k]) => !key.includes(k));
  const onConflict =
    updates.length === 0
      ? "DO NOTHING"
      : `DO UPDATE SET ${updates.map(([k]) => `${ident(k)} = excluded.${ident(k)}`).join(", ")}`;
  return {
    sql: `INSERT INTO ${ident(table)} (${cols.map(([k]) => ident(k)).join(", ")}) VALUES (${cols
      .map(() => "?")
      .join(", ")}) ON CONFLICT (${key.map(ident).join(", ")}) ${onConflict}`,
    params: cols.map(([, v]) => encodeValue(v)),
  };
}

/**
 * `UPDATE table SET … WHERE …`. Pass `expectChanges: 1` with a `rev` (or `state`) in `where` for a
 * compare-and-set: if another command got there first, the whole transaction rolls back.
 */
export function updateRows(
  table: string,
  set: RowInput,
  where: RowInput,
  expectChanges?: number,
): Write {
  const sets = defined(set);
  const w = whereClause(where);
  const cells = sets.map(([k]) =>
    inBody(table, k) ? "body = ?, packed = NULL" : `${ident(k)} = ?`,
  );
  const write: Write = {
    sql: `UPDATE ${ident(table)} SET ${cells.join(", ")} WHERE ${w.sql}`,
    params: [...sets.map(([, v]) => encodeValue(v)), ...w.params],
  };
  return expectChanges === undefined ? write : { ...write, expectChanges };
}

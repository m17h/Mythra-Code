// Findings in the store (protocol.md §5.4a): each as it stands now, and the lines it was written
// about, which never change.
import type { Finding, Receipt, ReceiptId } from "@mythra/protocol";
import type { Tx } from "../engine/tx.ts";
import type { Row } from "../store/messages.ts";
import { insertRow, updateRows } from "../store/sql.ts";
import type { Anchor } from "./lines.ts";

/** The lines a finding was written about, and the file they're in. No lines: it was about none. */
export interface StoredAnchor extends Anchor {
  /** `new`: the Receipt's files. `old`: those the attempt started from. */
  readonly tree: string;
  /** In that tree. */
  readonly path: string;
}

/** A finding as the engine keeps it: always placed on one of its attempt's Receipts. */
export type PlacedFinding = Finding & { receiptId: ReceiptId };

export interface OpenFinding {
  finding: PlacedFinding;
  anchor: StoredAnchor;
  /** Its attempt's newest. */
  receipt: Receipt;
}

/** Open findings, each with its attempt's newest Receipt (`toOpen`). */
export const OPEN_FINDINGS = `SELECT f.doc, f.anchor, r.doc AS receipt
  FROM findings f JOIN receipts r ON r.id = (SELECT id FROM receipts
    WHERE thread_id = f.thread_id ORDER BY created_at DESC, id DESC LIMIT 1)
  WHERE f.resolved = 0`;

export const toOpen = (row: Row): OpenFinding => ({
  finding: JSON.parse(String(row.doc)),
  anchor: JSON.parse(String(row.anchor)),
  receipt: JSON.parse(String(row.receipt)),
});

export function insertFinding(tx: Tx, f: PlacedFinding, anchor: StoredAnchor): void {
  tx.write(
    insertRow("findings", {
      id: f.id,
      task_id: f.taskId,
      thread_id: f.attemptThreadId,
      created_at: f.createdAt,
      anchor,
      ...changing(f),
    }),
  );
  publish(tx, f);
}

export function updateFinding(tx: Tx, f: PlacedFinding): void {
  tx.write(updateRows("findings", changing(f), { id: f.id }, 1));
  publish(tx, f);
}

const changing = (f: PlacedFinding) => ({
  receipt_id: f.receiptId,
  resolved: f.resolvedAt !== undefined,
  doc: f,
});

function publish(tx: Tx, f: PlacedFinding): void {
  tx.change({ op: "upsert", ref: { type: "finding", id: f.id }, value: f }, [`task:${f.taskId}`]);
}

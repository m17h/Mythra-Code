// Writing a finding (protocol.md §5.4a): the user's from the Receipt (commands.ts), or a second
// opinion's (M4.7). First its lines are looked up in the Receipt's diff, which asks Git, so outside
// any lane; then the caller's own transaction writes it.
import { FINDING_BODY_MAX, type Finding, type Receipt, type ReceiptId } from "@mythra/protocol";
import { parsePatch, snap } from "../engine/diffs.ts";
import { EngineError, notFound } from "../engine/errors.ts";
import type { EnginePorts } from "../engine/ports.ts";
import { loadDoc } from "../engine/rows.ts";
import type { Tx } from "../engine/tx.ts";
import type { Store } from "../store/store.ts";
import { firstLines, linesOn, quoteOf } from "./lines.ts";
import { folderOf } from "./place.ts";
import { insertFinding, type PlacedFinding, type StoredAnchor } from "./records.ts";

export interface FindingsHost {
  readonly store: Store;
  readonly ports: Pick<EnginePorts, "git" | "ids">;
}

/** What its writer says. The Receipt is the one whose diff they were looking at. */
export interface NewFinding
  extends Pick<
    Finding,
    "path" | "side" | "startLine" | "endLine" | "severity" | "body" | "source" | "reviewRunId"
  > {
  threadId: string;
  receiptId: ReceiptId;
}

/** Ready to be written: its lines are in its Receipt's diff, or it's on none (`unpinnedFinding`). */
export interface LocatedFinding {
  readonly finding: Omit<PlacedFinding, "id" | "createdAt">;
  readonly anchor: StoredAnchor;
}

/** Git shows a changed line's neighbours; the rest of the file only when a finding is about it. */
const NEAR = 3;
const WHOLE_FILE = 1_000_000;

export async function locateFinding(host: FindingsHost, n: NewFinding): Promise<LocatedFinding> {
  const body = n.body.trim();
  if (!body || body.length > FINDING_BODY_MAX) {
    throw invalid(`a finding needs a text of at most ${FINDING_BODY_MAX} characters`);
  }
  if (!(n.startLine >= 1 && n.endLine >= n.startLine))
    throw invalid("the last line is before the first");
  const receipt = await loadDoc<Receipt>(host.store, "receipts", n.receiptId);
  if (receipt?.threadId !== n.threadId) throw notFound("receipt", n.receiptId);
  const file = receipt.files.find((f) => f.path === n.path);
  if (!file || file.binary) throw invalid(`${n.path} has no lines in this Receipt's diff`);

  const folder = await folderOf(host.store, n.threadId);
  const base = await snap(host.store, receipt.baseSnapshotId);
  const read = async (context: number) => {
    const { git } = host.ports;
    const p = await git.filePatch(folder, base.tree, receipt.tree, file.path, context, file.from);
    const shown = linesOn(n.side, parsePatch(p.patch).hunks);
    const wanted: { text: string; changed: boolean }[] = [];
    // A range can name any number of lines, a reviewer's above all: stop at the first that isn't there.
    for (let at = n.startLine; at <= n.endLine; at++) {
      const line = shown.get(at);
      if (!line) return null;
      wanted.push(line);
    }
    return wanted;
  };
  const lines = (await read(NEAR)) ?? (await read(WHOLE_FILE));
  if (!lines) throw invalid(`${n.path} has no such lines`);
  if (n.side === "old" && !lines.some((l) => l.changed))
    throw invalid("those lines weren't removed");

  const texts = firstLines(lines.map((l) => l.text));
  const { side, startLine, endLine, severity, source, reviewRunId } = n;
  return {
    finding: {
      taskId: receipt.taskId,
      attemptThreadId: receipt.threadId,
      path: file.path,
      startLine,
      endLine,
      side,
      severity,
      body,
      source,
      ...(reviewRunId ? { reviewRunId } : {}),
      receiptId: receipt.id,
      quote: quoteOf(lines.map((l) => l.text)),
    },
    anchor: {
      tree: side === "new" ? receipt.tree : base.tree,
      path: side === "new" ? file.path : (file.from ?? file.path),
      side,
      startLine,
      endLine,
      lines: texts,
    },
  };
}

/**
 * What a second opinion says that's on no line of the diff: about a file the attempt didn't change,
 * lines that aren't there, or the change as a whole. There's nothing to look up and nothing to
 * follow, so its text has to say what it's about.
 */
export function unpinnedFinding(
  f: Omit<LocatedFinding["finding"], "path" | "side" | "startLine" | "endLine" | "quote">,
): LocatedFinding {
  const nowhere = { path: "", side: "new", startLine: 0, endLine: 0 } as const;
  return { finding: { ...f, ...nowhere }, anchor: { ...nowhere, tree: "", lines: [] } };
}

/**
 * In the caller's transaction. It's placed on the Receipt it was written on; when that isn't the
 * newest any more, the follower moves it on right after the commit.
 */
export function addFinding(
  host: Pick<FindingsHost, "ports">,
  tx: Tx,
  { finding, anchor }: LocatedFinding,
  at: string,
): PlacedFinding {
  const f = { ...finding, id: host.ports.ids.next("FindingId"), createdAt: at };
  insertFinding(tx, f, anchor);
  return f;
}

const invalid = (message: string) => new EngineError("INVALID_PARAMS", message);

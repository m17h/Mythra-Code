// One file's diff from one attempt's Receipt, exactly its evidence, with the open findings on it
// under their lines. Press a line's number, or drag over several, to write one there; with the
// keyboard the numbers are one tab stop (keyboard.md). A finding this diff can't place (the file's
// diff is cut there) is listed under it, never left out.
import { type EntityOf, selectConnection } from "@mythra/client";
import type { SnapshotId, ThreadId } from "@mythra/protocol";
import {
  Fragment,
  type KeyboardEvent,
  memo,
  type PointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import dw from "../done-when/doneWhen.module.css";
import { glow } from "../ui/glow.ts";
import styles from "./Diff.module.css";
import {
  covers,
  type DiffRow,
  type FileDiff,
  firstChange,
  lastRowOf,
  pinnedIn,
  type Range,
  rangeOf,
  rangeWords,
  rowsOf,
} from "./diff.ts";
import type { Draft } from "./draft.ts";
import { FindingForm } from "./FindingForm.tsx";
import { Severity, useResolve } from "./FindingParts.tsx";
import { type Finding, useFindings } from "./findings.ts";

type Receipt = EntityOf<"receipt">;
type FileEntry = Receipt["files"][number];

/** Bring this finding on screen, once its lines are drawn. */
export interface Show {
  finding: Finding;
  done: () => void;
}

export interface DiffProps {
  receipt: Receipt;
  file: FileEntry;
  /** The finding being written on this very diff. */
  draft: Draft | null;
  /** Start one on these lines, or move it there; null while this window can't add any. */
  pick: ((range: Range) => void) | null;
  /** The draft was added, or dropped. */
  done: () => void;
  show: Show | null;
}

export function Diff(p: DiffProps) {
  const diff = useFileDiff(p.receipt, p.file);
  if (diff === undefined) return <div className={styles.note}>Loading the diff…</div>;
  if (typeof diff === "string") return <div className={styles.note}>{diff}</div>;
  if (diff.binary) return <div className={styles.note}>A binary file: no text diff.</div>;
  return <Lines {...p} diff={diff} />;
}

/** Between the Receipt's base and the snapshot it's bound to; asked again after a reconnect. */
function useFileDiff(receipt: Receipt, file: FileEntry): FileDiff | string | undefined {
  const { threadId, baseSnapshotId: from, snapshotId: to } = receipt;
  const { path, from: was } = file;
  const client = useClient();
  const ready = useSelector(selectConnection).phase === "ready";
  const key = `${from}:${to}:${path}`;
  const [got, setGot] = useState<{ key: string; diff: FileDiff | string }>();
  const have = got?.key === key && typeof got.diff === "object";
  useEffect(() => {
    if (!ready || have) return;
    let live = true;
    const set = (diff: FileDiff | string) => live && setGot({ key, diff });
    const scope = { kind: "snapshots", from: from as SnapshotId, to: to as SnapshotId } as const;
    client
      .call("diff.file", {
        threadId: threadId as ThreadId,
        scope,
        path,
        ...(was ? { from: was } : {}),
      })
      .then(set, (err) => set(err instanceof Error ? err.message : String(err)));
    return () => {
      live = false;
    };
  }, [client, ready, have, threadId, from, to, path, was, key]);
  return got?.key === key ? got.diff : undefined;
}

type Picking = { from: number; to: number };

function Lines({ receipt, file, draft, pick, done, show, diff }: DiffProps & { diff: FileDiff }) {
  const box = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => rowsOf(diff.hunks), [diff]);
  const all = useFindings(receipt.threadId);
  const pinned = all.filter((f) => f.path === file.path && pinnedIn(f, receipt.id));
  /** The findings to draw under each row; under -1, the ones on lines that aren't there. */
  const strips = new Map<number, Finding[]>();
  for (const f of pinned) {
    const row = lastRowOf(rows, f);
    strips.set(row, [...(strips.get(row) ?? []), f]);
  }
  const [at, setAt] = useState(() => firstChange(rows));

  // Where picking began, and the rows picked so far. The ref is for the pointer's own events, which
  // can come faster than React draws.
  const anchor = useRef<number | null>(null);
  const now = useRef<Picking | null>(null);
  const [picking, setPicking] = useState<Picking | null>(null);
  const mark = (next: Picking | null) => {
    now.current = next;
    setPicking(next);
  };
  const marked = picking ? rangeOf(rows, picking.from, picking.to) : (draft?.range ?? null);

  const focus = (row: number) => {
    setAt(row);
    box.current?.querySelector<HTMLElement>(`[data-row="${row}"]`)?.focus();
  };
  const write = (p: Picking) => {
    const range = rangeOf(rows, p.from, p.to);
    mark(null);
    setAt(p.to);
    if (range) pick?.(range);
  };
  const close = () => {
    done();
    focus(at);
  };

  const onDown = (e: PointerEvent) => {
    const row = rowAt(e.target, "row");
    if (!pick || row === null || e.button !== 0) return;
    const from = e.shiftKey ? (anchor.current ?? at) : row;
    anchor.current = from;
    mark({ from, to: row });
    const end = (up: Event) => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (up.type === "pointerup" && now.current) write(now.current);
      else mark(null);
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  const onOver = (e: PointerEvent) => {
    const row = rowAt(e.target, "line");
    const p = now.current;
    if (row !== null && p && e.buttons === 1 && row !== p.to) mark({ from: p.from, to: row });
  };
  const onKey = (e: KeyboardEvent) => {
    const row = rowAt(e.target, "row");
    if (row === null) return;
    // Held since the Ctrl+Enter that added one, it would begin another.
    if (e.key === "Enter" && e.repeat) return e.preventDefault();
    if (e.key === "Escape" && picking) {
      e.stopPropagation();
      anchor.current = null;
      return mark(null);
    }
    const next = step(e.key, row, rows.length);
    if (next === null) return;
    e.preventDefault();
    if (e.shiftKey) {
      anchor.current = picking?.from ?? row;
      mark({ from: anchor.current, to: next });
    } else {
      anchor.current = null;
      mark(null);
    }
    focus(next);
  };

  const formAt = draft ? lastRowOf(rows, draft.range) : null;
  const form = draft && <FindingForm draft={draft} leave={() => focus(at)} done={close} />;
  const hunks = new Map(diff.hunks.map((h, i) => [i, h]));
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the line numbers in it are the controls
    <div
      ref={box}
      className={styles.diff}
      onPointerDown={onDown}
      onPointerOver={onOver}
      // Keeps a drag over the numbers from selecting text.
      onMouseDown={(e) => rowAt(e.target, "row") !== null && e.preventDefault()}
      onKeyDown={onKey}
      onClick={(e) => {
        // Enter, Space or a screen reader; the pointer's own press ended above.
        const row = rowAt(e.target, "row");
        if (row !== null && e.detail === 0) write(picking ?? { from: row, to: row });
      }}
    >
      <span className={styles.srOnly} role="status">
        {picking && marked ? `Picked ${rangeWords(marked)}` : ""}
      </span>
      <div className={styles.lines}>
        {rows.map((r, i) => {
          const h = rows[i - 1]?.hunk === r.hunk ? undefined : hunks.get(r.hunk);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a diff's rows never reorder
            <Fragment key={i}>
              {h && (
                <div className={`${styles.line} ${styles.hunk}`}>
                  <span />
                  <span />
                  <span>
                    @@ −{h.oldStart},{h.oldLines} +{h.newStart},{h.newLines} @@
                  </span>
                </div>
              )}
              <Line
                i={i}
                row={r}
                marked={marked !== null && covers(r, marked)}
                noted={pinned.some((f) => covers(r, f))}
                stop={i === at}
                adds={pick !== null}
              />
              {strips.get(i)?.map((f) => (
                <Strip
                  key={f.id}
                  finding={f}
                  show={show?.finding.id === f.id ? show : null}
                  leave={() => focus(i)}
                />
              ))}
              {formAt === i && form}
            </Fragment>
          );
        })}
        {diff.truncated && <div className={styles.note}>The rest of this file's diff is cut.</div>}
        {strips.get(-1)?.map((f) => (
          <Strip key={f.id} finding={f} unseen show={show?.finding.id === f.id ? show : null} />
        ))}
        {formAt === -1 && form}
      </div>
    </div>
  );
}

/** Which row something is in: `row` is its number alone, `line` all of it. */
function rowAt(target: EventTarget, kind: "row" | "line"): number | null {
  const el = target instanceof Element ? target.closest<HTMLElement>(`[data-${kind}]`) : null;
  return el ? Number(el.dataset[kind]) : null;
}

function step(key: string, row: number, count: number): number | null {
  if (key === "ArrowDown") return Math.min(row + 1, count - 1);
  if (key === "ArrowUp") return Math.max(row - 1, 0);
  if (key === "Home") return 0;
  return key === "End" ? count - 1 : null;
}

const SIGN: Partial<Record<DiffRow["t"], string>> = { "+": "+", "-": "−" };
const KIND: Partial<Record<DiffRow["t"], string>> = { "+": "Added line", "-": "Removed line" };

/** Drawn again only when something about this line changed: a diff can have thousands. */
const Line = memo(function Line({
  i,
  row,
  marked,
  noted,
  stop,
  adds,
}: {
  i: number;
  row: DiffRow;
  marked: boolean;
  noted: boolean;
  stop: boolean;
  adds: boolean;
}) {
  const num = row.new ?? row.old;
  return (
    <div
      className={styles.line}
      data-line={i}
      data-t={row.t}
      data-marked={marked || undefined}
      data-noted={noted || undefined}
    >
      {adds ? (
        <button
          type="button"
          className={styles.num}
          data-row={i}
          tabIndex={stop ? 0 : -1}
          aria-label={`${KIND[row.t] ?? "Line"} ${num}: add a finding`}
        >
          {num}
        </button>
      ) : (
        <span className={styles.num}>{num}</span>
      )}
      <span className={styles.sign}>{SIGN[row.t] ?? ""}</span>
      <span>{row.text}</span>
    </div>
  );
});

/** An open finding, right under its lines. */
function Strip({
  finding: f,
  show,
  leave,
  unseen,
}: {
  finding: Finding;
  show: Show | null;
  /** It's resolved, so it goes: back to its line. */
  leave?: () => void;
  /** The diff doesn't show its lines. */
  unseen?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const { button, error } = useResolve(f, leave);
  useEffect(() => {
    const el = box.current;
    if (!show || !el) return;
    show.done();
    el.scrollIntoView({ block: "center" });
    el.focus({ preventScroll: true });
    glow(el);
  }, [show]);
  return (
    <div ref={box} tabIndex={-1} className={`${styles.strip} ${dw.shown}`}>
      <div className={styles.stripHead}>
        <Severity finding={f} />
        <span className={styles.where}>
          {rangeWords(f)}
          {unseen && ", which this diff doesn't show"}
        </span>
        <span className={styles.stripEnd}>{button}</span>
      </div>
      {unseen && f.quote && <pre className={styles.quote}>{f.quote}</pre>}
      <p className={styles.body}>{f.body}</p>
      {error && (
        <p className={styles.problem} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

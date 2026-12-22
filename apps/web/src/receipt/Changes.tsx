// The files an attempt changed against the base (screens.md › Receipt), each opening its diff under
// it. Another attempt's changes can stand beside them, file by file, in the table's order. Findings
// are written on the lines themselves, on whichever attempt's diff they're about.
import { useEffect, useState } from "react";
import { Icon } from "../ui/Icon.tsx";
import styles from "./Changes.module.css";
import { Diff, type DiffProps, type Show } from "./Diff.tsx";
import { type FileRow, filesOf, pinnedIn, type Range } from "./diff.ts";
import { type Column, useDraft } from "./draft.ts";
import { type Finding, useFindings } from "./findings.ts";
import rc from "./Receipt.module.css";

/** As in the table on top: A before B, whichever the page is about. */
const inOrder = (a: Column, b: Column) => (a.thread.createdAt < b.thread.createdAt ? -1 : 1);

/** Keyed by the page's attempt: what's open, beside it and half written is that page's own. */
export function Changes({
  own,
  others,
  canAdd,
  show,
}: {
  own: Column;
  /** The task's other attempts that have a Receipt. */
  others: readonly Column[];
  canAdd: boolean;
  show: Show | null;
}) {
  const [draft, setDraft] = useDraft(own.thread.id);
  const [beside, setBeside] = useState<ReadonlySet<string>>(new Set());
  // While one is being written, the diffs stay the ones it's about, whatever ends meanwhile.
  const live = [own, ...others.filter((c) => beside.has(c.thread.id))].sort(inOrder);
  const columns = draft?.columns ?? live;
  const moved = columns.some(
    (c) => [own, ...others].find((x) => x.thread.id === c.thread.id)?.receipt.id !== c.receipt.id,
  );

  const files = filesOf(columns.map((c) => c.receipt));
  const first = own.receipt.files.find((f) => !f.binary)?.path;
  const [touched, setOpen] = useState<ReadonlySet<string>>();
  const open = touched ?? new Set([draft?.path ?? first]);
  const toggle = (path: string) => {
    const next = new Set(open as ReadonlySet<string>);
    if (!next.delete(path)) next.add(path);
    setOpen(next);
  };
  const wanted = show?.finding.path;
  // biome-ignore lint/correctness/useExhaustiveDependencies: opens it once, when asked
  useEffect(() => {
    if (wanted) setOpen(new Set([...(open as ReadonlySet<string>), wanted]));
  }, [show]);

  const pick = (threadId: string, path: string, range: Range) =>
    setDraft({
      columns,
      threadId,
      path,
      range,
      // Moved to other lines, it keeps what's typed.
      note: draft?.note ?? { severity: "shouldFix", body: "" },
    });
  const { stats } = own.receipt;
  return (
    <section className={rc.sec} aria-labelledby="rc-changes">
      <h2 className={`${rc.secHead} ${styles.head}`} id="rc-changes">
        Changes
        <span className={rc.meta}>
          {stats.files} {stats.files === 1 ? "file" : "files"} ·{" "}
          <Counts added={stats.insertions} removed={stats.deletions} />
          {stats.binary > 0 && ` · ${stats.binary} binary`}
        </span>
        {others.length > 0 && (
          <fieldset className={styles.compare} disabled={draft !== null}>
            <legend>Compare with</legend>
            {others.map(({ thread: t }) => (
              <button
                key={t.id}
                type="button"
                className={styles.letter}
                aria-label={`Attempt ${t.label}`}
                aria-pressed={columns.some((c) => c.thread.id === t.id)}
                data-tip={`Show attempt ${t.label}'s changes beside these`}
                onClick={() => {
                  const next = new Set(beside);
                  if (!next.delete(t.id)) next.add(t.id);
                  setBeside(next);
                }}
              >
                {t.label}
              </button>
            ))}
          </fieldset>
        )}
      </h2>
      {moved && (
        <p className={styles.moved} role="status">
          <Icon name="clock" size={14} />
          There's a newer Receipt. These are still the changes you're writing about.
        </p>
      )}
      {files.length === 0 ? (
        <p className={rc.quiet}>
          {columns.length > 1 ? "None of these attempts" : "This attempt"} changed no files.
        </p>
      ) : (
        <div className={styles.files}>
          {files.map((f) => (
            <div key={f.path}>
              <FileButton
                file={f}
                columns={columns}
                open={open.has(f.path)}
                toggle={() => toggle(f.path)}
              />
              {open.has(f.path) && (
                <Panes
                  file={f}
                  columns={columns}
                  pane={({ thread: t, receipt }, file) => ({
                    receipt,
                    file,
                    draft: draft?.threadId === t.id && draft.path === f.path ? draft : null,
                    pick: canAdd && t.state === "open" ? (r) => pick(t.id, f.path, r) : null,
                    done: () => setDraft(null),
                    show,
                  })}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <>
      <span className={rc.pos}>+{added}</span> <span className={rc.neg}>−{removed}</span>
    </>
  );
}

function FileButton({
  file: { path, entries },
  columns,
  open,
  toggle,
}: {
  file: FileRow;
  columns: readonly Column[];
  open: boolean;
  toggle: () => void;
}) {
  const one = columns.length === 1 ? entries[0] : undefined;
  return (
    <button type="button" className={styles.file} aria-expanded={open} onClick={toggle}>
      <Icon name="chevron-right" size={12} />
      <Icon name="file" size={14} />
      <span className={styles.path}>
        {one?.status === "renamed" && one.from ? `${one.from} → ${path}` : path}
      </span>
      {columns.map(({ thread, receipt }, i) => {
        const f = entries[i];
        return (
          <span key={thread.id} className={styles.did}>
            <Notes threadId={thread.id} receiptId={receipt.id} path={path} />
            {!one && <span className={styles.tile}>{thread.label}</span>}
            {f && f.status !== "modified" && <span className={styles.status}>{f.status}</span>}
            {!f ? (
              <span className={styles.status}>not changed</span>
            ) : f.binary ? (
              <span className={styles.status}>binary</span>
            ) : (
              <span>
                <Counts added={f.insertions} removed={f.deletions} />
              </span>
            )}
          </span>
        );
      })}
    </button>
  );
}

/** How many open findings one attempt has on this file. */
function Notes({
  threadId,
  receiptId,
  path,
}: {
  threadId: string;
  receiptId: string;
  path: string;
}) {
  const on = (f: Finding) => f.path === path && pinnedIn(f, receiptId);
  const n = useFindings(threadId).filter(on).length;
  if (n === 0) return null;
  return (
    <span className={styles.status}>
      {n} {n === 1 ? "finding" : "findings"}
    </span>
  );
}

/** The file's diff, or each attempt's next to the other. */
function Panes({
  file,
  columns,
  pane,
}: {
  file: FileRow;
  columns: readonly Column[];
  pane: (c: Column, entry: NonNullable<FileRow["entries"][number]>) => DiffProps;
}) {
  const [only, entry] = [columns[0], file.entries[0]];
  if (columns.length === 1 && only && entry) return <Diff {...pane(only, entry)} />;
  return (
    <div className={styles.panes}>
      {columns.map((c, i) => {
        const f = file.entries[i];
        return (
          <section
            key={c.thread.id}
            className={styles.pane}
            aria-label={`${file.path} in attempt ${c.thread.label}`}
          >
            <div className={styles.paneHead}>Attempt {c.thread.label}</div>
            {f ? (
              <Diff {...pane(c, f)} />
            ) : (
              <p className={styles.none}>It didn't change this file.</p>
            )}
          </section>
        );
      })}
    </div>
  );
}

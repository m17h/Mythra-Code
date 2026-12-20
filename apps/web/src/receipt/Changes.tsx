import type { CallResult, EntityOf } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useEffect, useState } from "react";
import { useClient } from "../data/hooks.ts";
import { Icon } from "../ui/Icon.tsx";
import styles from "./Receipt.module.css";

type Receipt = EntityOf<"receipt">;

/**
 * Files changed against the base, with their counts; a file opens its diff under it (the Receipt's
 * own snapshots). Basic for now: no syntax colours, one file at a time.
 */
export function Changes({ receipt }: { receipt: Receipt }) {
  const [open, setOpen] = useState<string | null>(null);
  const { stats, files } = receipt;
  return (
    <section className={styles.sec} aria-labelledby="rc-changes">
      <h2 className={styles.secHead} id="rc-changes">
        Changes
        <span className={styles.meta}>
          {stats.files} {stats.files === 1 ? "file" : "files"} ·{" "}
          <span className={styles.pos}>+{stats.insertions}</span>{" "}
          <span className={styles.neg}>−{stats.deletions}</span>
          {stats.binary > 0 && ` · ${stats.binary} binary`}
        </span>
      </h2>
      {files.length === 0 ? (
        <p className={styles.quiet}>This attempt changed no files.</p>
      ) : (
        <div className={styles.files}>
          {files.map((f) => (
            <div key={f.path}>
              <button
                type="button"
                className={styles.file}
                aria-expanded={open === f.path}
                onClick={() => setOpen(open === f.path ? null : f.path)}
              >
                <Icon name="chevron-right" size={12} />
                <Icon name="file" size={14} />
                <span className={styles.path}>
                  {f.status === "renamed" && f.from ? `${f.from} → ${f.path}` : f.path}
                </span>
                {f.status !== "modified" && <span className={styles.status}>{f.status}</span>}
                {f.binary ? (
                  <span className={styles.status}>binary</span>
                ) : (
                  <>
                    <span className={styles.pos}>+{f.insertions}</span>
                    <span className={styles.neg}>−{f.deletions}</span>
                  </>
                )}
              </button>
              {open === f.path && <Diff receipt={receipt} path={f.path} />}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** The file's diff between the Receipt's base and the snapshot it is bound to: exactly its evidence. */
function Diff({ receipt, path }: { receipt: Receipt; path: string }) {
  const { threadId, baseSnapshotId: from, snapshotId: to } = receipt;
  const client = useClient();
  const [diff, setDiff] = useState<CallResult<"diff.file"> | string>();
  useEffect(() => {
    let live = true;
    client
      .call("diff.file", {
        threadId: threadId as ThreadId,
        scope: { kind: "snapshots", from, to },
        path,
      })
      .then(
        (d) => live && setDiff(d),
        (err) => live && setDiff(err instanceof Error ? err.message : String(err)),
      );
    return () => {
      live = false;
    };
  }, [client, threadId, from, to, path]);

  if (diff === undefined) return <div className={styles.diffNote}>Loading the diff…</div>;
  if (typeof diff === "string") return <div className={styles.diffNote}>{diff}</div>;
  if (diff.binary) return <div className={styles.diffNote}>A binary file: no text diff.</div>;
  return (
    <div className={styles.diff}>
      {diff.hunks.map((h) => {
        let o = h.oldStart;
        let n = h.newStart;
        return (
          <div key={`${h.oldStart}:${h.newStart}`}>
            <div className={`${styles.dl} ${styles.hunk}`}>
              <span />
              <span />
              <span>
                @@ −{h.oldStart},{h.oldLines} +{h.newStart},{h.newLines} @@
              </span>
            </div>
            {h.lines.map((l, i) => {
              const num = l.t === "-" ? o++ : n++;
              if (l.t === " ") o++;
              return (
                <div
                  // biome-ignore lint/suspicious/noArrayIndexKey: a hunk's lines never reorder
                  key={i}
                  className={`${styles.dl} ${l.t === "+" ? styles.add : l.t === "-" ? styles.del : ""}`}
                >
                  <span className={styles.n}>{num}</span>
                  <span className={styles.s}>{l.t === "+" ? "+" : l.t === "-" ? "−" : ""}</span>
                  <span>{l.s}</span>
                </div>
              );
            })}
          </div>
        );
      })}
      {diff.truncated && (
        <div className={styles.diffNote}>The rest of this file's diff is cut.</div>
      )}
    </div>
  );
}

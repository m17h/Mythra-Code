// A log block of command output (primitives.md › Log and terminal): mono, pre-wrap with a hanging
// indent, ANSI colours from the tokens, URLs and file paths clickable through the shared detector
// in @mythra/client (the same one M3.13's Run output and terminal use).
import { detectTextLinks } from "@mythra/client";
import type { TextLink } from "@mythra/protocol";
import { memo, type ReactNode, useMemo } from "react";
import { unlessSelecting } from "../../ui/selecting.ts";
import { type AnsiColor, parseAnsi, type Segment } from "./ansi.ts";
import styles from "./output.module.css";

/** Inline blocks show the end of long output; the Run drawer (M3.13) is for reading all of it. */
const MAX_LINES = 1000;

const COLOR_CLASS: Record<AnsiColor, string | undefined> = {
  red: styles.red,
  green: styles.green,
  yellow: styles.yellow,
  blue: styles.blue,
  magenta: styles.magenta,
  cyan: styles.cyan,
};

function segClass(s: Segment): string | undefined {
  const c = [s.color && COLOR_CLASS[s.color], s.bold && styles.bold, s.dim && styles.dim];
  return c.filter(Boolean).join(" ") || undefined;
}

/** The line's segments split at link edges, links wrapped in a button that opens them. */
function renderLine(segs: Segment[], open: (l: TextLink) => void): ReactNode[] {
  const visible = segs.map((s) => s.text).join("");
  const links = detectTextLinks(visible);
  const out: ReactNode[] = [];
  let pos = 0;
  let li = 0;
  let linkParts: ReactNode[] = [];
  let n = 0;
  for (const seg of segs) {
    let from = 0;
    while (from < seg.text.length) {
      const link = links[li];
      const at = pos + from;
      const inLink = link && at >= link.start && at < link.end;
      const stop = inLink
        ? link.end
        : link && link.start > at
          ? link.start
          : Number.POSITIVE_INFINITY;
      const len = Math.min(seg.text.length - from, stop - at);
      const piece = (
        <span key={n++} className={segClass(seg)}>
          {seg.text.slice(from, from + len)}
        </span>
      );
      if (inLink) linkParts.push(piece);
      else out.push(piece);
      from += len;
      if (inLink && pos + from >= link.end) {
        out.push(
          <button
            key={n++}
            type="button"
            className={styles.link}
            data-url={link.kind === "url" ? link.target : undefined}
            title={
              link.kind === "url" ? `Open ${link.target}` : `Open ${link.target} in the editor`
            }
            onClick={unlessSelecting(() => open(link))}
          >
            {linkParts}
          </button>,
        );
        linkParts = [];
        li++;
      }
    }
    pos += seg.text.length;
  }
  if (linkParts.length) out.push(...linkParts);
  return out;
}

const Line = memo(function Line({ segs, open }: { segs: Segment[]; open: (l: TextLink) => void }) {
  return (
    <div className={styles.ln} data-share="line">
      {segs.length ? renderLine(segs, open) : <br />}
    </div>
  );
});

export function OutputLog({
  text,
  open,
  truncated,
}: {
  text: string;
  open: (l: TextLink) => void;
  /** Output before `text` was dropped (the engine keeps a bounded tail). */
  truncated?: boolean;
}) {
  const lines = useMemo(() => parseAnsi(text), [text]);
  const shown = lines.length > MAX_LINES ? lines.slice(-MAX_LINES) : lines;
  const cut = truncated || shown.length < lines.length;
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a focused log scrolls with the keyboard
    <div className={styles.log} tabIndex={0} role="log" aria-label="Command output">
      {cut && <div className={styles.cut}>Earlier output isn't shown here.</div>}
      {shown.map((segs, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: log lines are positional
        <Line key={i} segs={segs} open={open} />
      ))}
    </div>
  );
}

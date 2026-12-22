// A block of code (primitives.md › Code blocks): a header with the language, Wrap and Copy, over a
// sunken well that scrolls sideways unless wrapped. Copy and Wrap show on hover or focus. The text
// shows at once; syntax colour (Shiki in a worker, PLAN §2) is not wired yet.
import { useEffect, useId, useRef, useState } from "react";
import styles from "./CodeBlock.module.css";

export interface CodeBlockProps {
  code: string;
  /** The fence's info word ("ts", "bash"); shown as the label. */
  language?: string | undefined;
  /** Start wrapped (long single-line output reads better wrapped). */
  defaultWrap?: boolean;
}

const COPIED_MS = 1400;

export function CodeBlock({ code, language, defaultWrap = false }: CodeBlockProps) {
  const [wrap, setWrap] = useState(defaultWrap);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const labelId = useId();
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied("ok");
    } catch {
      setCopied("failed");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), COPIED_MS);
  }

  const label = language?.trim() || "Code";
  return (
    <figure className={styles.block} aria-labelledby={labelId}>
      <figcaption className={styles.head}>
        <span id={labelId} className={styles.lang}>
          {label}
        </span>
        <span className={styles.actions} data-share="skip">
          <button
            type="button"
            className={styles.action}
            aria-pressed={wrap}
            title={wrap ? "Don't wrap long lines" : "Wrap long lines"}
            onClick={() => setWrap((w) => !w)}
          >
            Wrap
          </button>
          <button type="button" className={styles.action} title="Copy the code" onClick={copy}>
            {copied === "ok" ? "Copied" : copied === "failed" ? "Couldn't copy" : "Copy"}
          </button>
        </span>
      </figcaption>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a focused block scrolls with ←/→ (primitives.md) */}
      <pre className={styles.pre} data-wrap={wrap || undefined} tabIndex={0}>
        <code>{code}</code>
      </pre>
      <span className={styles.status} role="status">
        {copied === "ok" ? "Copied to the clipboard" : ""}
      </span>
    </figure>
  );
}

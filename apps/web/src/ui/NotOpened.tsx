// A link the browser didn't open: why, and the address to copy instead.
import { CopyText } from "./CopyText.tsx";
import styles from "./NotOpened.module.css";
import { StateGlyph } from "./StateGlyph.tsx";

export function NotOpened({
  url,
  why,
  className = "",
}: {
  url: string;
  why: string;
  className?: string | undefined;
}) {
  return (
    <div className={`${styles.line} ${className}`}>
      <StateGlyph kind="failed" label="Not opened" />
      <span className={styles.text} role="alert">
        Not opened in your browser: {why.replace(/\.$/, "")}. Here's the link to copy:
        <code className={styles.address}>{url}</code>
      </span>
      <CopyText text={url} label="Copy link" />
    </div>
  );
}

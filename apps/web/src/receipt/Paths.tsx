import styles from "./Receipt.module.css";

const SHOWN = 6;

/** The files a flag is about, at the end of its line: a few, then how many more. */
export function Paths({ paths }: { paths: readonly string[] }) {
  if (paths.length === 0) return null;
  return (
    <span className={styles.riskPaths}>
      {paths.slice(0, SHOWN).map((p) => (
        <code key={p}>{p}</code>
      ))}
      {paths.length > SHOWN && <span>and {paths.length - SHOWN} more</span>}
    </span>
  );
}

import styles from "./Tick.module.css";

interface Line {
  n: number | null;
  mark: "+" | "−" | "";
  text: string;
}

/** The lines of a one-file unified diff, each with its line number in the file it belongs to. */
export function patchLines(patch: string): Line[] {
  const out: Line[] = [];
  let before = 0;
  let after = 0;
  let inside = false;
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      if (inside) out.push({ n: null, mark: "", text: "…" });
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      inside = true;
    } else if (!inside || line === "" || line.startsWith("\\")) {
      // The file names above the first hunk, and "No newline at end of file".
    } else if (line.startsWith("-")) {
      out.push({ n: before++, mark: "−", text: line.slice(1) });
    } else if (line.startsWith("+")) {
      out.push({ n: after++, mark: "+", text: line.slice(1) });
    } else {
      out.push({ n: after++, mark: "", text: line.slice(1) });
      before++;
    }
  }
  return out;
}

/** What ticking writes, line by line, as the Receipt draws a diff; a plan's long lines wrap. */
export function Patch({
  path,
  branch,
  patch,
}: {
  path: string;
  /** Where it's committed. */
  branch: string | null;
  patch: string;
}) {
  return (
    <figure className={styles.patch}>
      <figcaption>
        <code>{path}</code>
        {branch && (
          <>
            {" on "}
            <code>{branch}</code>
          </>
        )}
      </figcaption>
      <div className={styles.lines}>
        {patchLines(patch).map((l, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: a patch's lines never reorder
            key={i}
            className={styles.line}
            data-mark={l.mark || undefined}
          >
            <span className={styles.n}>{l.n}</span>
            <span className={styles.s}>{l.mark}</span>
            <span className={styles.t}>{l.text.replace(/\r$/, "")}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}

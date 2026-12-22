// The Receipt's findings (product.md §2.6, protocol.md §5.4a): every one on this attempt, worst
// first. The open ones Request changes sends; one whose lines are gone stays here as outdated, with
// what they said; the resolved ones rest behind their count and can be reopened.
import type { EntityOf } from "@mythra/client";
import { type FocusEvent, useEffect, useRef, useState } from "react";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { pinnedIn, rangeWords } from "./diff.ts";
import { Severity, useResolve } from "./FindingParts.tsx";
import styles from "./Findings.module.css";
import { type Finding, openWords } from "./findings.ts";
import rc from "./Receipt.module.css";

export function Findings({
  findings,
  receipt,
  canAdd,
  show,
}: {
  findings: readonly Finding[];
  receipt: EntityOf<"receipt">;
  canAdd: boolean;
  /** Bring one on screen in the changes below. */
  show: (f: Finding) => void;
}) {
  const [unfolded, setUnfolded] = useState(false);
  const place = usePlace(findings);
  const open = findings.filter((f) => !f.resolvedAt);
  const resolved = findings.filter((f) => f.resolvedAt);
  const changed = new Set(receipt.files.map((f) => f.path));
  const row = (f: Finding) => (
    <Row
      key={f.id}
      finding={f}
      show={pinnedIn(f, receipt.id) && changed.has(f.path) ? () => show(f) : null}
    />
  );
  if (findings.length === 0 && receipt.files.length === 0) return null;
  return (
    <section className={rc.sec} aria-labelledby="rc-findings">
      <h2 className={rc.secHead} id="rc-findings">
        Findings
        {open.length > 0 && <span className={rc.meta}>{openWords(findings)}</span>}
      </h2>
      {findings.length === 0 ? (
        <p className={rc.quiet}>
          None yet.
          {canAdd &&
            " Press a line number in the changes below, or drag over several, to say what should change there."}
        </p>
      ) : (
        <div className={rc.rows} {...place}>
          {open.map(row)}
          {resolved.length > 0 && (
            <button
              type="button"
              className={styles.fold}
              data-place=""
              aria-expanded={unfolded}
              onClick={() => setUnfolded(!unfolded)}
            >
              <Icon name="chevron-right" size={12} />
              {resolved.length} resolved
            </button>
          )}
          {unfolded && resolved.map(row)}
        </div>
      )}
    </section>
  );
}

/**
 * A finding you resolve or reopen leaves its row, and your focus with it: the row that takes its
 * place gets it, so the list can be worked through from the keyboard.
 */
function usePlace(findings: readonly Finding[]) {
  const ref = useRef<HTMLDivElement>(null);
  const at = useRef(-1);
  const places = () => [...(ref.current?.querySelectorAll<HTMLElement>("[data-place]") ?? [])];
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the list itself changed
  useEffect(() => {
    if (at.current < 0 || document.activeElement !== document.body) return;
    const now = places();
    now[Math.min(at.current, now.length - 1)]?.focus();
  }, [findings]);
  return {
    ref,
    onFocus: (e: FocusEvent<HTMLElement>) => {
      at.current = places().indexOf(e.target);
    },
    onBlur: (e: FocusEvent<HTMLElement>) => {
      // A button that waits for the engine loses it too, and that isn't you leaving.
      if (!e.target.matches(":disabled")) at.current = -1;
    },
  };
}

function Row({ finding: f, show }: { finding: Finding; show: (() => void) | null }) {
  const { button, error } = useResolve(f);
  const gone = f.outdated && !f.resolvedAt;
  return (
    <div className={styles.finding} data-resolved={f.resolvedAt ? "" : undefined}>
      <div className={styles.top}>
        <Severity finding={f} />
        {f.path ? (
          <span className={styles.place}>
            {gone && "Outdated: this was about "}
            <code>{f.path}</code>, {rangeWords(f)}
            {gone && ", before it changed"}
          </span>
        ) : (
          <span className={styles.place}>Not on a line of the changes</span>
        )}
      </div>
      <div className={styles.acts}>
        {show && (
          <Button size="sm" variant="ghost" tip="Show it in the changes" onClick={show}>
            Show
          </Button>
        )}
        {button}
      </div>
      <p className={styles.body}>{f.body}</p>
      {gone && f.quote && <pre className={styles.quote}>{f.quote}</pre>}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

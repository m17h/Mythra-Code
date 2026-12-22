// What a finding shows wherever it's listed: its weight as a word (only a blocker is red), whose it
// is, and Resolve or Reopen. Each press sends one command; what's shown after it is the engine's.
import type { FindingId } from "@mythra/protocol";
import { useCommand } from "../data/commands.ts";
import { plainly } from "../done-when/model.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./Findings.module.css";
import { type Finding, severityWord } from "./findings.ts";

export function Severity({ finding: f }: { finding: Finding }) {
  return (
    <>
      <span className={styles.severity} data-severity={f.severity}>
        {severityWord(f.severity)}
      </span>
      {f.source === "review" && <span className={styles.source}>Second opinion</span>}
    </>
  );
}

/** Its button, and beside it why the engine refused. `after` runs once it's done. */
export function useResolve(f: Finding, after?: () => void) {
  const resolve = useCommand("findings.resolve");
  const reopen = useCommand("findings.reopen");
  const c = f.resolvedAt ? reopen : resolve;
  return {
    error: c.error && plainly(c.error),
    button: (
      <Button
        size="sm"
        variant="ghost"
        busy={c.pending}
        disabled={c.disabled}
        data-place=""
        onClick={async () => {
          if (await c.run({ findingId: f.id as FindingId })) after?.();
        }}
      >
        {f.resolvedAt ? "Reopen" : "Resolve"}
      </Button>
    ),
  };
}

import type { EntityOf } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useCommand } from "../data/commands.ts";
import { isLive, plainly, staleWords } from "../done-when/model.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { isStale } from "./evidence.ts";
import { useOutput } from "./output.tsx";
import { Paths } from "./Paths.tsx";
import styles from "./Receipt.module.css";
import { testsTouched } from "./repro.ts";
import { checkFacts, checkGlyph, checkWord } from "./words.ts";

type CheckRun = EntityOf<"checkRun">;

/**
 * The attempt's checks (`runsNow`): name, result, exit code, time, and the output one click away.
 * Labelled as observations made on this host (product.md §2.6). They ran the attempt's own tests, so
 * what it did to those is said right here, beside the passes. A result from before the files changed
 * is a ghost, and the checks can run again.
 */
export function Checks({
  runs,
  names,
  risks,
  files,
  threadId,
  open,
}: {
  runs: readonly CheckRun[];
  names: ReadonlyMap<string, string>;
  risks: EntityOf<"receipt">["risks"];
  files: EntityOf<"receipt">["files"];
  threadId: string;
  /** The attempt is still open, so its checks can run again. */
  open: boolean;
}) {
  const again = useCommand("checks.run");
  const running = runs.some(isLive);
  const touched = runs.some((r) => r.status === "passed") ? testsTouched(risks, files) : null;
  return (
    <section className={styles.sec} aria-labelledby="rc-checks">
      <h2 className={styles.secHead} id="rc-checks">
        Checks
        {runs.length > 0 && <span className={styles.meta}>{summary(runs)}</span>}
        {open && runs.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            icon="restart"
            busy={again.pending || running}
            disabled={again.disabled || running}
            tip="Run them on the files as they are now"
            className={styles.headEnd}
            // All that are approved now. Naming these would refuse them all once one is turned off.
            onClick={() => void again.run({ threadId: threadId as ThreadId })}
          >
            Re-run
          </Button>
        )}
      </h2>
      {again.error && (
        <p className={styles.error} role="alert">
          {plainly(again.error)}
        </p>
      )}
      {runs.length === 0 ? (
        <p className={styles.quiet}>
          No checks ran for this attempt. Add checks to the project to have them run after each
          turn.
        </p>
      ) : (
        <div className={styles.rows}>
          {runs.map((r) => (
            <CheckRow key={r.id} run={r} name={names.get(r.checkId) ?? r.command} />
          ))}
          {touched && (
            <div className={styles.risk}>
              <span className={styles.flag}>
                <Icon name="flag" size={14} />
                This attempt {touched.did} tests
              </span>
              <span className={styles.riskDetail}>Read the changes before you trust a pass.</span>
              <Paths paths={touched.paths} />
            </div>
          )}
        </div>
      )}
      {runs.length > 0 && (
        <p className={styles.note}>
          Checks ran on this computer, in the attempt's checkout. An agent with full access could
          have changed what they saw.
        </p>
      )}
    </section>
  );
}

/** "2 passed · 1 failed". */
function summary(runs: readonly CheckRun[]): string {
  const all = runs.map(tally);
  return ["passed", "failed", "running", "stopped", "out of date"]
    .map((word) => [all.filter((x) => x === word).length, word] as const)
    .flatMap(([n, word]) => (n > 0 ? [`${n} ${word}`] : []))
    .join(" · ");
}

/** What a run counts as. From before the files changed, it's neither a pass nor a failure. */
function tally(run: CheckRun): string {
  if (isStale(run)) return "out of date";
  if (isLive(run)) return "running";
  const glyph = checkGlyph(run.status);
  return glyph === "passed" || glyph === "failed" ? glyph : "stopped";
}

function CheckRow({ run, name }: { run: CheckRun; name: string }) {
  const output = useOutput(run);
  const stale = isStale(run);
  return (
    <div className={styles.check}>
      <div className={styles.checkLine} data-ghost={stale || undefined}>
        <StateGlyph kind={checkGlyph(run.status)} label="" />
        {/* A check made for a criterion is named after its command. */}
        {name !== run.command && <span className={styles.checkName}>{name}</span>}
        <code
          className={styles.checkCmd}
          data-name={name === run.command || undefined}
          title={run.command}
        >
          {run.command}
        </code>
        <span className={styles.checkResult} data-status={checkGlyph(run.status)}>
          {checkWord(run.status)}
        </span>
        {stale && <span className={styles.checkWhy}>{staleWords(run.freshness)}</span>}
        <span className={styles.checkFacts}>{checkFacts(run)}</span>
        {output.button}
      </div>
      {run.mutated && (
        <div className={styles.flag}>
          <Icon name="flag" size={14} />
          <span>
            Changed files while it ran
            {run.mutatedFiles?.length ? `: ${run.mutatedFiles.join(", ")}` : ""}
          </span>
        </div>
      )}
      {output.panel}
    </div>
  );
}

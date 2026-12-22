import type { EntityOf } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useState } from "react";
import { useCommand } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { isLive, plainly, staleWords } from "../done-when/model.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { isStale } from "./evidence.ts";
import styles from "./Receipt.module.css";
import { checkGlyph, checkWord, duration } from "./words.ts";

type CheckRun = EntityOf<"checkRun">;

const TAIL = 64 * 1024;

/**
 * The attempt's checks (`runsNow`): name, result, exit code, time, and the output one click away.
 * Labelled as observations made on this host (product.md §2.6). A result from before the files
 * changed is a ghost, and the checks can run again.
 */
export function Checks({
  runs,
  names,
  threadId,
  open,
}: {
  runs: readonly CheckRun[];
  names: ReadonlyMap<string, string>;
  threadId: string;
  /** The attempt is still open, so its checks can run again. */
  open: boolean;
}) {
  const again = useCommand("checks.run");
  const running = runs.some(isLive);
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
  const client = useClient();
  const [output, setOutput] = useState<{ text: string; more: boolean } | "loading" | string>();
  const shown = output !== undefined;
  const toggle = async () => {
    if (shown) return setOutput(undefined);
    setOutput("loading");
    try {
      const r = await client.call("output.read", {
        outputId: run.outputId,
        offset: 0,
        length: TAIL,
      });
      setOutput({ text: r.data, more: !r.eof });
    } catch (err) {
      setOutput(`Couldn't read the output: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const facts = [
    run.exitCode !== undefined && run.status !== "passed" ? `exit ${run.exitCode}` : "",
    duration(run.durationMs),
  ].filter(Boolean);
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
        <span className={styles.checkFacts}>{facts.join(" · ")}</span>
        <Button size="sm" variant="ghost" aria-expanded={shown} onClick={() => void toggle()}>
          {shown ? "Hide output" : "Output"}
        </Button>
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
      {output === "loading" && <p className={styles.quiet}>Reading the output…</p>}
      {typeof output === "string" && output !== "loading" && (
        <p className={styles.error}>{output}</p>
      )}
      {typeof output === "object" && (
        <pre className={styles.output}>
          {output.text || "No output."}
          {(output.more || run.outputTruncated) && "\n… the rest is cut"}
        </pre>
      )}
    </div>
  );
}

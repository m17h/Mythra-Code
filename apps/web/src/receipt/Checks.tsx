import type { EntityOf } from "@mythra/client";
import { useState } from "react";
import { useClient } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import styles from "./Receipt.module.css";
import { checkGlyph, checkWord, duration } from "./words.ts";

type CheckRun = EntityOf<"checkRun">;

const TAIL = 64 * 1024;

/**
 * The checks this Receipt is bound to: name, result, exit code, time, and the output one click
 * away. Labelled as observations made on this host (product.md §2.6).
 */
export function Checks({
  runs,
  names,
}: {
  runs: readonly CheckRun[];
  names: ReadonlyMap<string, string>;
}) {
  return (
    <section className={styles.sec} aria-labelledby="rc-checks">
      <h2 className={styles.secHead} id="rc-checks">
        Checks
        {runs.length > 0 && <span className={styles.meta}>{summary(runs)}</span>}
      </h2>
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

function summary(runs: readonly CheckRun[]): string {
  const passed = runs.filter((r) => r.status === "passed").length;
  const failed = runs.filter((r) => checkGlyph(r.status) === "failed").length;
  const parts = [`${passed} passed`];
  if (failed) parts.push(`${failed} failed`);
  const other = runs.length - passed - failed;
  if (other) parts.push(`${other} other`);
  return parts.join(" · ");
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
  return (
    <div className={styles.check}>
      <div className={styles.checkLine}>
        <StateGlyph kind={checkGlyph(run.status)} label="" />
        <span className={styles.checkName}>{name}</span>
        <code className={styles.checkCmd} title={run.command}>
          {run.command}
        </code>
        <span className={styles.checkResult} data-status={checkGlyph(run.status)}>
          {checkWord(run.status)}
        </span>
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

import type { EntityOf } from "@mythra/client";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { useOutput } from "./output.tsx";
import { Paths } from "./Paths.tsx";
import styles from "./Receipt.module.css";
import { testsTouched } from "./repro.ts";
import { checkFacts, checkGlyph, checkWord } from "./words.ts";

type CheckRun = EntityOf<"checkRun">;

/**
 * The checks this Receipt is bound to: name, result, exit code, time, and the output one click
 * away. Labelled as observations made on this host (product.md §2.6). They ran the attempt's own
 * tests, so what it did to those is said right here, beside the passes.
 */
export function Checks({
  runs,
  names,
  risks,
}: {
  runs: readonly CheckRun[];
  names: ReadonlyMap<string, string>;
  risks: EntityOf<"receipt">["risks"];
}) {
  const touched = runs.some((r) => r.status === "passed") ? testsTouched(risks) : null;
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
  const output = useOutput(run);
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

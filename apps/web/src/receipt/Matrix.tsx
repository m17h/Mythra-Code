// The task's attempts side by side (screens.md › Receipt): what each one took, and one row per done
// criterion, check and risk, so they can be told apart at a glance. A column's head chooses that
// attempt: the sections and the action bar below are then its own, so the one you pick is one press
// from Keep, and then Land.
import type { EntityOf } from "@mythra/client";
import type { AttemptTotals, ThreadId } from "@mythra/protocol";
import { useNavigate } from "@tanstack/react-router";
import { type CSSProperties, useMemo } from "react";
import { attemptState } from "../attempts/data.ts";
import { agentName } from "../composer/binding.ts";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useModels } from "../composer/useModels.ts";
import { useCommand } from "../data/commands.ts";
import { useDeskByThread } from "../data/frame.ts";
import { useSelector } from "../data/hooks.ts";
import { plainly } from "../done-when/model.ts";
import { threadGlyph } from "../frame/threads.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { isStale } from "./evidence.ts";
import styles from "./Matrix.module.css";
import { type Cell, type Lines, matrixRows, receiptOf } from "./matrix.ts";
import { receiptPath } from "./path.ts";
import rc from "./Receipt.module.css";
import { extraWords } from "./Said.tsx";
import { costWords, tookWords } from "./useTotals.ts";

type Thread = EntityOf<"thread">;

export function Matrix({
  attempts,
  current,
  totals,
}: {
  attempts: readonly Thread[];
  current: string;
  totals: ReadonlyMap<string, AttemptTotals>;
}) {
  const receipts = useSelector((s) => s.entities.receipt);
  const criterion = useSelector((s) => s.entities.criterion);
  const verdicts = useSelector((s) => s.entities.criterionEvaluation);
  const runs = useSelector((s) => s.entities.checkRun);
  const defs = useSelector((s) => s.entities.checkDefinition);
  const findings = useSelector((s) => s.entities.finding);
  const taskId = attempts[0]?.taskId;
  const rows = useMemo(() => {
    const criteria = [...criterion.values()].filter((c) => c.taskId === taskId && !c.removed);
    return matrixRows(attempts, {
      receipts,
      criteria,
      verdicts,
      runs,
      defs,
      findings,
      now: new Date(),
    });
  }, [attempts, taskId, receipts, criterion, verdicts, runs, defs, findings]);
  const started = rows.some((r) => r.start);
  const chosen = (i: number) => (attempts[i]?.id === current ? "" : undefined);
  const columns = { "--n": attempts.length, "--start": started ? 1 : 0 } as CSSProperties;
  return (
    <div className={styles.well} style={columns}>
      <table className={styles.table} aria-label="The attempts at this task, side by side">
        <colgroup>
          <col className={styles.nameCol} />
          {started && <col className={styles.startCol} />}
          {attempts.map((t) => (
            <col key={t.id} />
          ))}
        </colgroup>
        <Heads attempts={attempts} current={current} started={started} totals={totals} />
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row" className={styles.name}>
                <span className={r.code ? styles.code : undefined} data-clamp="">
                  {r.name}
                </span>
                {r.command && (
                  <code className={styles.command} data-tip-overflow="">
                    {r.command}
                  </code>
                )}
              </th>
              {started && <td>{r.start && <Evidence cell={r.start} />}</td>}
              {r.cells.map((c, i) => (
                <td key={attempts[i]?.id} data-chosen={chosen(i)}>
                  {c ? <Evidence cell={c} /> : <Nothing />}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Heads({
  attempts,
  current,
  started,
  totals,
}: {
  attempts: readonly Thread[];
  current: string;
  started: boolean;
  totals: ReadonlyMap<string, AttemptTotals>;
}) {
  const desk = useDeskByThread();
  const models = useModels([...new Set(attempts.map((t) => t.binding.provider))]);
  const providers = useSelector((s) => s.entities.provider);
  return (
    <thead>
      <tr>
        <td className={styles.name} />
        {started && (
          <th scope="col" className={styles.start}>
            Starting files
          </th>
        )}
        {attempts.map((t) => {
          const { provider, model } = t.binding;
          const total = totals.get(t.id);
          const cost = total && costWords(total, t, providers.get(provider));
          return (
            <Head
              key={t.id}
              thread={t}
              desk={desk.get(t.id)}
              chosen={t.id === current}
              model={agentName(models.get(provider), model)}
              took={total ? tookWords(total) : ""}
              cost={cost ?? null}
              told={total?.instructions?.length ?? 0}
            />
          );
        })}
      </tr>
    </thead>
  );
}

function Head({
  thread: t,
  desk,
  chosen,
  model,
  took,
  cost,
  told,
}: {
  thread: Thread;
  /** Its Inbox entries, so its state here is the one the Inbox and the sidebar show. */
  desk: readonly EntityOf<"deskEntry">[] | undefined;
  chosen: boolean;
  model: string;
  took: string;
  cost: { text: string; tip: string } | null;
  /** How many messages it got after its first one: the others may have had less to go by. */
  told: number;
}) {
  const navigate = useNavigate();
  const again = useCommand("checks.run");
  const receipt = useSelector((s) => receiptOf(t, { receipts: s.entities.receipt }));
  const ready = t.activity === "idle" && t.review === "unreviewed" && t.latestReceiptId;
  const glyph = threadGlyph(t, desk) ?? (ready && t.state === "open" ? "review" : null);
  // While its agent works, the files are meant to change: the state says so already.
  const stale = receipt && isStale(receipt) && !t.activeTurnId;
  return (
    <th scope="col" className={styles.head} data-chosen={chosen ? "" : undefined}>
      <button
        type="button"
        className={styles.choose}
        aria-current={chosen ? "page" : undefined}
        data-tip={chosen ? undefined : `Choose attempt ${t.label}`}
        onClick={() => !chosen && void navigate(receiptPath(t.projectId, t.id))}
      >
        <span className={styles.who}>
          <span className={styles.letter}>{t.label}</span>
          <ProviderLogo provider={{ id: t.binding.provider }} />
          <span className={styles.model}>{model}</span>
        </span>
        <span className={styles.state}>
          {glyph && <StateGlyph kind={glyph} label="" />}
          {attemptState(t, desk)}
        </span>
        {(took || cost) && (
          <span className={styles.took}>
            {took}
            {took && cost && " · "}
            {cost && <span data-tip={cost.tip}>{cost.text}</span>}
          </span>
        )}
        {told > 0 && <span className={styles.told}>{extraWords(told)}</span>}
      </button>
      {stale && (
        <span className={styles.stale}>
          <Icon name="clock" size={12} />
          The files changed since
          {t.state === "open" && receipt.checkRunIds.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              busy={again.pending}
              disabled={again.disabled}
              tip="Run its checks on the files as they are now"
              onClick={() => void again.run({ threadId: t.id as ThreadId })}
            >
              Re-run
            </Button>
          )}
        </span>
      )}
      {again.error && (
        <span className={rc.error} role="alert">
          {plainly(again.error)}
        </span>
      )}
    </th>
  );
}

function Nothing() {
  return (
    <span className={styles.nothing}>
      <span aria-hidden="true">—</span>
      <span className={styles.srOnly}>Nothing yet</span>
    </span>
  );
}

function LineCount({ lines }: { lines: Lines }) {
  return (
    <span className={styles.lines}>
      <span className={rc.pos}>+{lines.added}</span>{" "}
      <span className={rc.neg}>−{lines.removed}</span>
    </span>
  );
}

function Evidence({ cell: c }: { cell: Cell }) {
  return (
    <div className={styles.cell}>
      {(c.text || c.glyph) && (
        <span className={styles.said} data-ghost={c.ghost || undefined}>
          {c.glyph && <StateGlyph kind={c.glyph} label={c.label ?? ""} />}
          <span>
            {c.text}
            {c.lines && <LineCount lines={c.lines} />}
          </span>
        </span>
      )}
      {c.detail && (
        <span className={styles.detail} data-under={c.glyph ? "" : undefined}>
          {c.detail}
        </span>
      )}
      {c.flags?.map((f) => (
        <span
          key={f.text}
          className={styles.flag}
          data-ghost={c.ghost || undefined}
          data-tip={f.paths.length > 0 ? f.paths.join(", ") : undefined}
        >
          <Icon name="flag" size={12} />
          <span>
            {f.text}
            {f.lines && <LineCount lines={f.lines} />}
          </span>
        </span>
      ))}
    </div>
  );
}

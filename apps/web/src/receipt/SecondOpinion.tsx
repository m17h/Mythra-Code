// The Receipt's second opinions (product.md §2.6, screens.md › Receipt, M4.7): another provider's
// agent read these changes and says what it would fix. Only the button starts one, once; the states
// are the engine's. What it found is its word, not a check: it never holds back Keep or Land.
import type { EntityOf } from "@mythra/client";
import type { ReviewRunId } from "@mythra/protocol";
import { useEffect, useRef, useState } from "react";
import { agentName } from "../composer/binding.ts";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useModels } from "../composer/useModels.ts";
import { useCanCall, useCommand } from "../data/commands.ts";
import { useProviders, useSelector } from "../data/hooks.ts";
import { plainly } from "../done-when/model.ts";
import { useCapability } from "../thread-about/data.ts";
import { useElapsed } from "../timeline/RunRow.tsx";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { formatUsd } from "../usage/math.ts";
import rc from "./Receipt.module.css";
import styles from "./SecondOpinion.module.css";
import { SecondOpinionDialog } from "./SecondOpinionDialog.tsx";
import {
  type Finding,
  findingsOf,
  placeOf,
  type ReviewRun,
  reviewersFor,
  reviewsOf,
  severityWord,
  standing,
} from "./secondOpinion.ts";
import { duration } from "./words.ts";

type Thread = EntityOf<"thread">;
type Receipt = EntityOf<"receipt">;

export function SecondOpinion({ thread, receipt }: { thread: Thread; receipt: Receipt }) {
  const served = useCapability("secondOpinion");
  const allowed = useCanCall("review.start");
  const { providers } = useProviders();
  const runs = useSelector((s) => reviewsOf(s.entities.reviewRun, thread.id));
  const models = useModels([...new Set(runs.map((r) => String(r.provider)))]);
  const [asking, setAsking] = useState(false);
  /** The one asked for here. Its button goes while it runs, so its row takes the focus. */
  const [started, setStarted] = useState<string>();
  const discarded = thread.review === "discarded";
  // A sub-agent's work is part of its parent's attempt.
  if (!served || thread.lineage.kind === "child" || (discarded && runs.length === 0)) return null;

  const reviewers = reviewersFor(providers.values(), receipt.provider);
  const running = runs.some((r) => r.status === "running");
  // The one to read: a cancelled one says nothing, so what came before it still does.
  const latest = runs.find((r) => r.status !== "cancelled");
  const can = reviewers.length > 0 && receipt.stats.files > 0 && !discarded;
  return (
    <section className={rc.sec} aria-labelledby="rc-second">
      <h2 className={`${rc.secHead} ${styles.head}`} id="rc-second">
        Second opinion
        {can && !running && (
          <Button
            size="sm"
            variant="ghost"
            className={rc.headEnd}
            disabled={!allowed}
            onClick={() => {
              setStarted(undefined);
              setAsking(true);
            }}
          >
            {runs.length > 0 ? "Ask again…" : "Ask for one…"}
          </Button>
        )}
      </h2>
      {runs.length === 0 && (
        <p className={rc.quiet}>{idle(receipt.stats.files > 0, reviewers.length > 0)}</p>
      )}
      {runs.map((run) => (
        <Review
          key={run.id}
          run={run}
          name={agentName(models.get(String(run.provider)), run.model)}
          current={run.receiptId === receipt.id || run.tree === receipt.tree}
          newest={run === latest}
          takesFocus={run.id === started && !asking}
        />
      ))}
      <SecondOpinionDialog
        thread={thread}
        receipt={receipt}
        reviewers={reviewers}
        open={asking}
        onClose={() => setAsking(false)}
        onStarted={(id) => {
          setStarted(id);
          setAsking(false);
        }}
      />
    </section>
  );
}

function idle(changes: boolean, reviewer: boolean): string {
  if (!changes) return "This Receipt lists no changed files, so there's nothing to review.";
  return reviewer
    ? "An agent from another provider reads these changes and lists what it would fix. You pick which one, and it can't change anything."
    : "An agent from another provider could read these changes and list what it would fix. Sign one in under Settings › Providers.";
}

function Review({
  run,
  name,
  current,
  newest,
  takesFocus,
}: {
  run: ReviewRun;
  /** The reviewer's model, as the composer names it. */
  name: string;
  /** It read the files this Receipt describes. */
  current: boolean;
  newest: boolean;
  takesFocus: boolean;
}) {
  const found = useSelector((s) => findingsOf(s.entities.finding, run.id));
  const cancel = useCommand("review.cancel");
  const elapsed = useElapsed(run.startedAt, run.endedAt);
  // The newest is open until a newer one comes in, or until you say.
  const [picked, setPicked] = useState<boolean>();
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (takesFocus) row.current?.focus();
  }, [takesFocus]);
  const open = picked ?? (newest && current);
  const running = run.status === "running";
  const stands = standing(run, found);
  const cost = run.usage && run.usage.billing !== "subscription" ? run.usage.estimatedCostUsd : 0;
  const took = run.endedAt
    ? duration(Date.parse(run.endedAt) - Date.parse(run.startedAt))
    : elapsed;
  const facts = [took, cost === 0 ? "" : formatUsd(cost)].filter(Boolean).join(" · ");
  const more = found.length > 0 || !!run.summary;
  const stop = async () => {
    // The button goes with the review.
    if (await cancel.run({ reviewRunId: run.id as ReviewRunId })) row.current?.focus();
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for fields
    <div
      ref={row}
      role="group"
      aria-label={`Second opinion from ${name}`}
      tabIndex={-1}
      className={styles.review}
    >
      <div className={rc.rows}>
        <div className={rc.check}>
          <div className={current ? rc.checkLine : `${rc.checkLine} ${styles.earlier}`}>
            <StateGlyph kind={stands.glyph} label="" />
            <span className={`${rc.checkName} ${styles.who}`}>
              <ProviderLogo provider={{ id: run.provider }} />
              {name}
            </span>
            <span className={styles.stands} role="status">
              {stands.text}
            </span>
            {!current && <span className={rc.checkWhy}>About earlier changes</span>}
            <span className={rc.checkFacts}>{facts}</span>
            {running ? (
              <Button
                size="sm"
                variant="ghost"
                busy={cancel.pending}
                disabled={cancel.disabled}
                onClick={() => void stop()}
              >
                Cancel
              </Button>
            ) : (
              more && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={open}
                  onClick={() => setPicked(!open)}
                >
                  {open ? "Hide" : "Show"}
                </Button>
              )
            )}
          </div>
          {run.status === "failed" && run.error && (
            <p className={`${styles.said} ${styles.why}`}>{run.error}</p>
          )}
          {open && run.summary && <p className={styles.said}>{run.summary}</p>}
          {cancel.error && (
            <p className={rc.error} role="alert">
              {plainly(cancel.error)}
            </p>
          )}
        </div>
        {open && found.map((f) => <Row key={f.id} finding={f} raw={f.id === run.rawFindingId} />)}
      </div>
      {open && run.refused > 0 && (
        <p className={rc.note}>
          It asked {run.refused === 1 ? "once" : `${run.refused} times`} to do more than read, and
          was refused.
        </p>
      )}
    </div>
  );
}

function Row({ finding: f, raw }: { finding: Finding; raw: boolean }) {
  const place = placeOf(f);
  return (
    <div className={styles.finding} data-severity={f.severity}>
      <span className={styles.mark}>
        <Icon name={f.severity === "note" ? "chat" : "flag"} size={14} />
      </span>
      <span className={styles.where}>
        <span className={styles.severity}>{severityWord(f.severity)}</span>
        {place && <code>{place}</code>}
        {place && f.side === "old" && <span>in what was removed</span>}
        {raw && <span>What it wrote, as it is: Mythra couldn't read this part as findings.</span>}
      </span>
      {raw ? <pre className={styles.raw}>{f.body}</pre> : <p className={styles.body}>{f.body}</p>}
    </div>
  );
}

import type { EntityOf } from "@mythra/client";
import { ThreadId } from "@mythra/protocol";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo } from "react";
import { AttemptRow } from "../attempts/AttemptRow.tsx";
import { useAttempts } from "../attempts/data.ts";
import { agentName } from "../composer/binding.ts";
import { useModels } from "../composer/useModels.ts";
import { useClient, useSelector, useThread } from "../data/hooks.ts";
import { checkRunsOf } from "../done-when/data.ts";
import { threadPath } from "../routes/nav.ts";
import { useCapability, useTask } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useToast } from "../ui/Toast.tsx";
import { Actions } from "./Actions.tsx";
import { Changes } from "./Changes.tsx";
import { Checks } from "./Checks.tsx";
import { DoneWhen } from "./DoneWhen.tsx";
import { isStale, runsNow } from "./evidence.ts";
import { LandStatus } from "./LandStatus.tsx";
import { Paths } from "./Paths.tsx";
import styles from "./Receipt.module.css";
import { Reproduction } from "./Repro.tsx";
import { reproChecks } from "./repro.ts";
import { SecondOpinion } from "./SecondOpinion.tsx";
import { useLandLook } from "./useLand.ts";
import { duration, outcomeWord, riskWord } from "./words.ts";

type Receipt = EntityOf<"receipt">;

/**
 * An attempt's Receipt (product.md §2.6, screens.md › Receipt), basic for alpha 1: one attempt,
 * its outcome, checks with their states, risk flags, what the agent says (kept apart from what
 * Mythra observed), and the files it changed. Opening it never marks anything reviewed.
 */
export function ReceiptPage() {
  const params = useParams({ strict: false }) as { projectId: string; threadId: string };
  const { from } = useSearch({ strict: false }) as { from?: string };
  const parsed = ThreadId.safeParse(params.threadId);
  if (!parsed.success) {
    return <p className={styles.notice}>This link doesn't point at an attempt.</p>;
  }
  return (
    <ReceiptFor projectId={params.projectId} threadId={parsed.data} fromInbox={from === "inbox"} />
  );
}

function ReceiptFor({
  projectId,
  threadId,
  fromInbox,
}: {
  projectId: string;
  threadId: ThreadId;
  fromInbox: boolean;
}) {
  const client = useClient();
  const navigate = useNavigate();
  const toast = useToast();
  const { thread, status } = useThread(threadId);
  // An open pull request is looked at again each time its Receipt or thread opens.
  useLandLook(thread);
  // The task's other attempts, with their latest Receipts.
  useTask(thread?.taskId);
  const attempts = useAttempts(thread?.taskId);
  // Check names come from the project's check definitions.
  useEffect(() => client.subscribe("project", { projectId }).unsubscribe, [client, projectId]);
  const receipt = useSelector((s) =>
    thread?.latestReceiptId ? s.entities.receipt.get(thread.latestReceiptId) : undefined,
  );
  // The thread's subscription follows its checkout, so the lease stays current here.
  const lease = useSelector((s) =>
    thread?.checkoutId ? s.entities.checkout.get(thread.checkoutId)?.lease : undefined,
  );
  const allRuns = useSelector((s) => s.entities.checkRun);
  const ownRuns = useSelector((s) => checkRunsOf(s.entities.checkRun, threadId));
  const defs = useSelector((s) => s.entities.checkDefinition);
  const runs = useMemo(() => (receipt ? runsNow(receipt, ownRuns) : []), [receipt, ownRuns]);
  // A run on the starting files may be another attempt's.
  const repro = useMemo(
    () => (receipt ? reproChecks(receipt, allRuns, defs) : []),
    [receipt, allRuns, defs],
  );
  const reproOn = useCapability("reproChecks");
  const setup = useSelector(
    (s) => s.entities.project.get(projectId as never)?.worktreeSetupCommand,
  );
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of defs.values()) m.set(d.id, d.name);
    return m;
  }, [defs]);

  const loading = status?.phase !== "live" && status?.phase !== "stale";
  if (!thread || !receipt) {
    return (
      <div className={styles.scroll}>
        <div className={styles.page}>
          <h1 className={styles.title}>Receipt</h1>
          {loading && !thread ? (
            <div
              className={styles.skeleton}
              role="status"
              aria-busy="true"
              aria-label="Loading the Receipt"
            />
          ) : (
            <p className={styles.quiet}>
              {status?.reason ?? "No Receipt yet. One is made when a run ends in a Git checkout."}
            </p>
          )}
        </div>
      </div>
    );
  }

  const done = (_act: string, text: string) => {
    // Opened from the Inbox: go back there, where the selection has moved on to the next entry.
    toast({ text });
    if (fromInbox) void navigate({ to: "/inbox" });
  };

  return (
    <div className={styles.scroll}>
      <div className={styles.page} data-flip="page" data-flip-x="center">
        <div className={styles.head}>
          <h1 className={styles.title}>Receipt</h1>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void navigate(threadPath(projectId, threadId))}
          >
            Open thread
            <Icon name="arrow-right" size={14} />
          </Button>
        </div>
        <AttemptRow attempts={attempts} current={threadId} />
        <Outcome receipt={receipt} label={attempts.length > 1 ? "" : thread.label} />
        {isStale(receipt) && (
          <p className={styles.stale} role="status">
            <Icon name="clock" size={14} className={styles.staleIcon} />
            The files changed after this Receipt. Its risks and changes are from before that.
          </p>
        )}
        <DoneWhen threadId={threadId} />
        <Checks
          runs={runs}
          names={names}
          risks={receipt.risks}
          threadId={threadId}
          open={thread.state === "open"}
        />
        {reproOn && <Reproduction thread={thread} checks={repro} setup={setup} />}
        <Risks receipt={receipt} />
        <AgentSays receipt={receipt} />
        <SecondOpinion thread={thread} receipt={receipt} />
        <Changes receipt={receipt} />
        <LandStatus thread={thread} />
        <Actions thread={thread} receipt={receipt} checkRuns={runs} lease={lease} done={done} />
      </div>
    </div>
  );
}

/** The model's label ("Opus 5.5"), as the composer names it, not its id. */
function useModelLabel(receipt: Receipt): string {
  const models = useModels([String(receipt.provider)]);
  return agentName(models.get(String(receipt.provider)), receipt.model);
}

/** The outcome line: how the run ended, how long it took, which model, what it cost. */
function Outcome({ receipt, label }: { receipt: Receipt; label: string }) {
  const cost = receipt.usage?.estimatedCostUsd;
  const model = useModelLabel(receipt);
  return (
    <div className={styles.outcome}>
      {label && <span className={styles.letter}>{label}</span>}
      <span>
        <span className={styles.lbl}>Run</span> {outcomeWord(receipt.outcome)} in{" "}
        {duration(receipt.durationMs)}
      </span>
      <span>
        <span className={styles.lbl}>Model</span> {model}
      </span>
      {typeof cost === "number" && (
        <span>
          <span className={styles.lbl}>Estimated</span> ${cost.toFixed(2)}
        </span>
      )}
      <span>
        <span className={styles.lbl}>Tree</span>{" "}
        <code className={styles.mono}>{receipt.tree.slice(0, 7)}</code>
      </span>
    </div>
  );
}

function Risks({ receipt }: { receipt: Receipt }) {
  return (
    <section className={styles.sec} aria-labelledby="rc-risks">
      <h2 className={styles.secHead} id="rc-risks">
        Risks
        {receipt.risks.length > 0 && <span className={styles.meta}>{receipt.risks.length}</span>}
      </h2>
      {receipt.risks.length === 0 ? (
        <p className={styles.quiet}>None found.</p>
      ) : (
        <div className={styles.rows}>
          {receipt.risks.map((r) => (
            <div key={r.kind} className={styles.risk}>
              <span className={styles.flag}>
                <Icon name="flag" size={14} />
                {riskWord(r.kind)}
              </span>
              {r.detail && <span className={styles.riskDetail}>{r.detail}</span>}
              <Paths paths={r.paths} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** What the agent reported, visibly separate from what Mythra observed. */
function AgentSays({ receipt }: { receipt: Receipt }) {
  const r = receipt.agentReport;
  const model = useModelLabel(receipt);
  return (
    <section className={styles.sec} aria-labelledby="rc-says">
      <h2 className={styles.secHead} id="rc-says">
        Agent says <span className={styles.meta}>{model}</span>
      </h2>
      {!r ? (
        <p className={styles.quiet}>The agent didn't file a report for this run.</p>
      ) : (
        <div className={styles.says}>
          <p>{r.summary}</p>
          <ReportList title="Verified" items={r.verified} />
          <ReportList title="Not verified" items={r.notVerified} />
          <ReportList title="Risks it sees" items={r.risks} />
          <ReportList title="Follow-ups" items={r.followUps} />
        </div>
      )}
    </section>
  );
}

function ReportList({ title, items }: { title: string; items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <>
      <h3 className={styles.listHead}>{title}</h3>
      <ul>
        {items.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </>
  );
}

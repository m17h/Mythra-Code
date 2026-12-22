import type { EntityOf } from "@mythra/client";
import { ThreadId } from "@mythra/protocol";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useAttempts } from "../attempts/data.ts";
import { agentName } from "../composer/binding.ts";
import { useModels } from "../composer/useModels.ts";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector, useThread } from "../data/hooks.ts";
import { checkRunsOf } from "../done-when/data.ts";
import { threadPath } from "../routes/nav.ts";
import { useCapability, useTask } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useToast } from "../ui/Toast.tsx";
import { type Act, Actions } from "./Actions.tsx";
import { Changes } from "./Changes.tsx";
import { Checks } from "./Checks.tsx";
import { DoneWhen } from "./DoneWhen.tsx";
import { isStale, runsNow } from "./evidence.ts";
import { Findings } from "./Findings.tsx";
import { type Finding, useFindings } from "./findings.ts";
import { LandStatus } from "./LandStatus.tsx";
import { Matrix } from "./Matrix.tsx";
import { receiptOf } from "./matrix.ts";
import { Paths } from "./Paths.tsx";
import styles from "./Receipt.module.css";
import { Reproduction } from "./Repro.tsx";
import { reproChecks } from "./repro.ts";
import { SecondOpinion } from "./SecondOpinion.tsx";
import { useLandLook } from "./useLand.ts";
import { duration, outcomeWord, riskWord } from "./words.ts";

type Receipt = EntityOf<"receipt">;

/**
 * An attempt's Receipt (product.md §2.6, screens.md › Receipt): its outcome, Done when, checks with
 * their states, risk flags, what the agent says (kept apart from what Mythra observed), what another
 * one says of it, the findings and the files it changed. With other attempts at the task, all their
 * evidence stands side by side on top, and the rest is about the one you chose. Opening it never marks
 * anything reviewed.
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
  const findingsOn = useCapability("findings");
  const canAdd = useCanCall("findings.add") && findingsOn;
  const findings = useFindings(threadId);
  const [wanted, setWanted] = useState<Finding | null>(null);
  const receipts = useSelector((s) => s.entities.receipt);
  const setup = useSelector(
    (s) => s.entities.project.get(projectId as never)?.worktreeSetupCommand,
  );
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of defs.values()) m.set(d.id, d.name);
    return m;
  }, [defs]);

  const loading = status?.phase !== "live" && status?.phase !== "stale";
  const several = attempts.length > 1;
  const head = (
    <div className={styles.head}>
      <h1 className={styles.title}>Receipt</h1>
      {thread && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void navigate(threadPath(projectId, threadId))}
        >
          Open thread
          <Icon name="arrow-right" size={14} />
        </Button>
      )}
    </div>
  );
  const compared = several && <Matrix attempts={attempts} current={threadId} />;
  if (!thread || !receipt) {
    return (
      <div className={styles.scroll}>
        <div className={styles.page}>
          {head}
          {compared}
          {loading && !thread ? (
            <div
              className={styles.skeleton}
              role="status"
              aria-busy="true"
              aria-label="Loading the Receipt"
            />
          ) : (
            <p className={`${styles.quiet} ${styles.none}`}>
              {status?.reason ??
                `${several ? `Attempt ${thread?.label} has no Receipt yet` : "No Receipt yet"}. One is made when a run ends in a Git checkout.`}
            </p>
          )}
        </div>
      </div>
    );
  }

  const done = (act: Act, text: string) => {
    // The attempt goes on in its thread.
    const open = () => void navigate(threadPath(projectId, threadId));
    toast({ text, ...(act === "ask" ? { action: { label: "Open thread", run: open } } : {}) });
    // Opened from the Inbox: go back there, where the selection has moved on to the next entry.
    if (fromInbox) void navigate({ to: "/inbox" });
  };
  const evidence = (
    <>
      <DoneWhen threadId={threadId} />
      <Checks
        runs={runs}
        names={names}
        risks={receipt.risks}
        files={receipt.files}
        threadId={threadId}
        open={thread.state === "open"}
      />
      {reproOn && <Reproduction thread={thread} checks={repro} setup={setup} />}
      <Risks receipt={receipt} />
    </>
  );
  const others = attempts.flatMap((t) => {
    const r = receiptOf(t, { receipts });
    return r && t.id !== threadId ? [{ thread: t, receipt: r }] : [];
  });

  return (
    <div className={styles.scroll}>
      <div className={styles.page} data-flip="page" data-flip-x="center">
        {head}
        {compared}
        <Outcome receipt={receipt} label={thread.label} />
        {isStale(receipt) && (
          <p className={styles.stale} role="status">
            <Icon name="clock" size={14} className={styles.staleIcon} />
            The files changed after this Receipt. Its risks and changes are from before that.
          </p>
        )}
        {/* Side by side, the evidence was on top: what it says and its changes come next. */}
        {!several && evidence}
        <AgentSays receipt={receipt} />
        <SecondOpinion thread={thread} receipt={receipt} />
        {findingsOn && (
          <Findings
            findings={findings}
            receipt={receipt}
            canAdd={canAdd && thread.state === "open"}
            show={setWanted}
          />
        )}
        <Changes
          key={threadId}
          own={{ thread, receipt }}
          others={others}
          canAdd={canAdd}
          show={wanted && { finding: wanted, done: () => setWanted(null) }}
        />
        {several && evidence}
        <LandStatus thread={thread} />
        <Actions
          key={`${threadId} actions`}
          thread={thread}
          receipt={receipt}
          checkRuns={runs}
          lease={lease}
          done={done}
        />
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
                {riskWord(r, receipt.files)}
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

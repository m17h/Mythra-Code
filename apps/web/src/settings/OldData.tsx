// Settings › Mythra 1.x (PLAN M7.1): what the 1.x import brought over, what it didn't and why, and
// Import again for what isn't here yet (`oldData.import`; removed items stay removed). The engine
// reports all of it on the `oldData` topic; this section only shows it.
import type { OldDataLeftBehind, OldDataSkipReason } from "@mythra/protocol";
import { useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { callFailure, type OldDataStatus, useOldData } from "./data.ts";
import { Group, Problem, Row, SectionHead, StatusLine } from "./parts.tsx";
import styles from "./Settings.module.css";

type Run = NonNullable<OldDataStatus["lastRun"]>;
type Counts = Run["added"];
type Kind = "project" | "chat" | "thread";

const NOUN: Record<Kind, [string, string]> = {
  project: ["project", "projects"],
  chat: ["chat", "chats"],
  thread: ["thread", "threads"],
};
const count = (n: number, [one, many]: readonly [string, string]) => `${n} ${n === 1 ? one : many}`;
// The store is lenient: a newer engine's value reads as "unknown", worded plainly.
const noun = (k: string) => NOUN[k as Kind] ?? ["item", "items"];

/** "3 projects, 12 chats and 41 threads"; empty kinds left out. */
export function countsText(c: Counts): string {
  const parts = (["project", "chat", "thread"] as const)
    .map((k) => ({ n: c[`${k}s`], k }))
    .filter((p) => p.n > 0)
    .map((p) => count(p.n, NOUN[p.k]));
  if (parts.length < 2) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

const WHY: Record<OldDataSkipReason, string> = {
  subagent: "Sub-agent threads; in 1.x they lived inside the thread that started them.",
  noProject: "They ran in a folder that isn't one of your 1.x projects.",
  unreadable: "1.x's record of them couldn't be read.",
  removed: "You removed them from Mythra, so importing again never brings them back.",
  projectRemoved: "Their project was removed from Mythra.",
};

const why = (r: string) => WHY[r as OldDataSkipReason] ?? "Mythra didn't bring them over.";

const LEFT: Record<OldDataLeftBehind, [string, string]> = {
  schedules: ["schedule", "schedules"],
  workflows: ["workflow", "workflows"],
  checkpoints: ["checkpoint", "checkpoints"],
  worktrees: ["worktree", "worktrees"],
  runCommands: ["Run command", "Run commands"],
  customAgents: ["custom agent", "custom agents"],
  queuedMessages: ["queued message", "queued messages"],
  drafts: ["draft", "drafts"],
};

const when = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function statusLine(s: OldDataStatus): { ok: boolean; todo?: boolean; text: string } {
  const run = s.lastRun;
  if (s.running) return { ok: false, todo: true, text: "Importing from 1.x…" };
  if (!run) return { ok: false, todo: true, text: "Not imported yet" };
  const at = when.format(new Date(run.endedAt ?? run.startedAt));
  if (run.outcome === "done") return { ok: true, text: `Imported ${at}` };
  if (run.outcome === "interrupted") {
    return { ok: false, text: "The last import was interrupted. Import again to finish it." };
  }
  return { ok: false, text: `The last import failed (${at})` };
}

function ImportAgain({ status }: { status: OldDataStatus }) {
  const client = useClient();
  const allowed = useCanCall("oldData.import");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const why = !status.found ? "Mythra Code 1.x's data isn't on this computer." : undefined;
  async function run() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.call("oldData.import", {});
    } catch (err) {
      setError(callFailure(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {error && <Problem>{error}</Problem>}
      <Button
        busy={busy || status.running}
        disabled={!allowed || !!why || status.running}
        tip={why ?? "Brings in what isn't here yet. What you removed stays removed."}
        onClick={() => void run()}
      >
        Import again
      </Button>
    </>
  );
}

function LastRun({ run }: { run: Run }) {
  const added = countsText(run.added);
  const left = run.leftBehind
    .flatMap((l) => {
      const words = LEFT[l.what as OldDataLeftBehind];
      return words ? [count(l.count, words)] : [];
    })
    .join(", ");
  return (
    <>
      <Group title="Last import">
        <Row
          title="Added"
          desc={added ? `${added}.` : "Nothing new: everything from 1.x is already here."}
        />
        {run.withoutHistory > 0 && (
          <Row
            title={`${count(run.withoutHistory, NOUN.thread)} without their messages`}
            desc="Their messages stayed with the provider in 1.x (Codex keeps its own), so only their titles came over."
          />
        )}
        {run.historyUnreadable > 0 && (
          <Row
            title={`${count(run.historyUnreadable, NOUN.thread)} whose history couldn't be read`}
            desc="They came over with their titles and a note saying so."
          />
        )}
      </Group>
      <Group title="Not brought over">
        {run.skipped.map((s) => (
          <Row
            key={`${s.kind}:${s.reason}`}
            title={count(s.count, noun(s.kind))}
            desc={why(s.reason)}
          />
        ))}
        <Row
          title="Stays with 1.x"
          desc={`${left ? `${left}, and ` : ""}sign-ins, approvals, paired devices and settings. Mythra never brings these over.`}
        />
      </Group>
    </>
  );
}

export function OldData() {
  const { status, phase } = useOldData();
  const line = status && statusLine(status);
  return (
    <>
      <SectionHead
        title="Mythra Code 1.x"
        sub="Your projects, chats and threads from Mythra Code 1.x on this computer. Mythra reads a copy of 1.x's data and never changes it, so 1.x keeps working as it was."
      />
      {!status || !line ? (
        <Group>
          <Row
            title={
              phase === "error"
                ? "This engine doesn't import Mythra Code 1.x's data"
                : "Looking for Mythra Code 1.x…"
            }
          />
        </Group>
      ) : (
        <>
          <Group>
            <Row
              title="Import"
              desc={
                <>
                  <StatusLine ok={line.ok} todo={line.todo}>
                    {line.text}
                  </StatusLine>
                  {status.lastRun?.outcome === "failed" && (
                    <Problem>{status.lastRun.error}</Problem>
                  )}
                </>
              }
            >
              <ImportAgain status={status} />
            </Row>
            <Row title="Brought over" desc={countsText(status.imported) || "Nothing yet."} />
            <Row
              title="1.x data folder"
              desc={
                status.found ? (
                  <span className={styles.mono}>{status.folder}</span>
                ) : (
                  "Mythra Code 1.x's data isn't on this computer."
                )
              }
            />
          </Group>
          {status.lastRun && status.lastRun.outcome !== "running" && (
            <LastRun run={status.lastRun} />
          )}
        </>
      )}
    </>
  );
}

// What each attempt at a task took (protocol.md §5.4a): asked again when the engine says a run of one
// started or ended, never on a timer.
import { type EntityOf, selectConnection } from "@mythra/client";
import type { AttemptTotals, TaskId } from "@mythra/protocol";
import { useEffect, useState } from "react";
import { accountOf } from "../composer/accounts.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { formatUsd } from "../usage/math.ts";
import { duration } from "./words.ts";

type Thread = EntityOf<"thread">;
type Provider = EntityOf<"provider">;

export function useTotals(attempts: readonly Thread[]): ReadonlyMap<string, AttemptTotals> {
  const client = useClient();
  const ready = useSelector(selectConnection).phase === "ready";
  const taskId = attempts[0]?.taskId;
  const runs = attempts.map((t) => `${t.activeTurnId}:${t.latestReceiptId}`).join(" ");
  const [totals, setTotals] = useState<ReadonlyMap<string, AttemptTotals>>(new Map());
  // biome-ignore lint/correctness/useExhaustiveDependencies: `runs` is what changes the answer
  useEffect(() => {
    if (!ready || !taskId) return;
    let live = true;
    client.call("attempt.totals", { taskId: taskId as TaskId }).then(
      (r) => live && setTotals(new Map(r.attempts.map((a) => [a.threadId, a as AttemptTotals]))),
      () => {}, // Only facts beside the evidence: without them the columns say nothing about cost.
    );
    return () => {
      live = false;
    };
  }, [client, ready, taskId, runs]);
  return totals;
}

/** "4m 21s in 3 runs". Empty until one ended. */
export function tookWords(t: AttemptTotals): string {
  if (t.runs === 0) return "";
  return `${duration(t.durationMs)}${t.runs > 1 ? ` in ${t.runs} runs` : ""}`;
}

/** What it cost: money an API key was billed, or the plan that covered it. */
export function costWords(
  { usage }: AttemptTotals,
  thread: Thread,
  provider: Provider | undefined,
): { text: string; tip: string } | null {
  if (!usage) return null;
  const usd = formatUsd(usage.estimatedCostUsd);
  if (usage.billing !== "subscription") {
    const text = usage.estimatedCostUsd === null ? "cost unknown" : usd;
    return { text, tip: "Its sub-agents included, estimated at API prices" };
  }
  const { account } = accountOf(provider, thread.binding.account);
  const plan = account?.auth.label || provider?.auth.label;
  const same = usage.estimatedCostUsd === null ? "" : ` At API prices it would be about ${usd}.`;
  return { text: plan || "on a plan", tip: `Your plan covers it: no money spent.${same}` };
}

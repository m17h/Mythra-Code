// The rows of second opinions: the run, what it found and what it used (protocol.md §5.4a, §5.4b).
// Every write is published on the task's topic, which is where a Receipt reads them.
import { randomUUID } from "node:crypto";
import { type engine, insertRow, type Store } from "@mythra/core";
import type { Finding, ReviewRun, UsageAmount } from "@mythra/protocol";
import type { TokenUsage } from "@mythra/provider-kit";
import { estimateRecord, type PricingTable } from "@mythra/usage";
import { parseAll, type Tx } from "./base.ts";
import type { ReadFinding } from "./second-opinion-reply.ts";

const topics = (run: ReviewRun) => [`task:${run.taskId}`];

function publish(tx: Tx, run: ReviewRun): void {
  tx.change({ op: "upsert", ref: { type: "reviewRun", id: run.id }, value: run }, topics(run));
}

export function insertReview(tx: Tx, run: ReviewRun): void {
  tx.write(
    insertRow("review_runs", {
      id: run.id,
      thread_id: run.attemptThreadId,
      status: run.status,
      started_at: run.startedAt,
      doc: run,
    }),
  );
  publish(tx, run);
}

export function putReview(tx: Tx, run: ReviewRun): void {
  tx.write({
    sql: "UPDATE review_runs SET status = ?, doc = ? WHERE id = ?",
    params: [run.status, JSON.stringify(run), run.id],
    expectChanges: 1,
  });
  publish(tx, run);
}

export async function loadReview(store: Store, id: string): Promise<ReviewRun | null> {
  const rows = await store.all("SELECT doc FROM review_runs WHERE id = ?", [id]);
  return parseAll<ReviewRun>(rows)[0] ?? null;
}

/** The ones still running, of one attempt or of all. */
export async function runningReviews(store: Store, threadId?: string): Promise<ReviewRun[]> {
  return parseAll<ReviewRun>(
    await store.all(
      "SELECT doc FROM review_runs WHERE status = 'running' AND (? IS NULL OR thread_id = ?)",
      [threadId ?? null, threadId ?? null],
    ),
  );
}

/** What a review found, in its own order, on the lines of the Receipt it read. */
export function insertFindings(
  tx: Tx,
  run: ReviewRun,
  found: readonly ReadFinding[],
  at: string,
  ids: engine.EnginePorts["ids"],
): Finding[] {
  return found.map((f) => {
    const finding: Finding = {
      id: ids.next("FindingId"),
      taskId: run.taskId,
      attemptThreadId: run.attemptThreadId,
      ...f,
      source: "review",
      reviewRunId: run.id,
      createdAt: at,
      receiptId: run.receiptId,
    };
    const row = { id: finding.id, thread_id: finding.attemptThreadId, created_at: at };
    tx.write(insertRow("findings", { ...row, doc: finding }));
    const ref = { type: "finding", id: finding.id } as const;
    tx.change({ op: "upsert", ref, value: finding }, topics(run));
    return finding;
  });
}

/** Counted against the attempt, like its own turns: spending limits and the Usage page see it. */
export function insertUsage(
  tx: Tx,
  run: ReviewRun,
  projectId: string,
  t: TokenUsage,
  at: string,
): void {
  tx.write(
    insertRow("usage_records", {
      id: randomUUID(),
      at,
      day: at.slice(0, 10),
      provider: run.provider,
      model: run.model,
      billing: run.billing,
      project_id: projectId,
      thread_id: run.attemptThreadId,
      input_tokens: t.inputTokens,
      output_tokens: t.outputTokens,
      cached_input_tokens: t.cachedInputTokens,
      reasoning_tokens: t.reasoningTokens ?? null,
      estimated_cost_usd: t.costUsdHint,
    }),
  );
}

/** The same as the run shows it, priced from the list. */
export function usageOf(
  run: ReviewRun,
  projectId: string,
  t: TokenUsage,
  at: string,
  table: PricingTable,
): UsageAmount {
  const { id, provider, model, billing, attemptThreadId: threadId } = run;
  const tokens = {
    inputTokens: t.inputTokens,
    outputTokens: t.outputTokens,
    cachedInputTokens: t.cachedInputTokens,
    ...(t.reasoningTokens === undefined ? {} : { reasoningTokens: t.reasoningTokens }),
  };
  const record = { id, at, provider, model, billing, projectId, threadId, turnId: null, ...tokens };
  return { ...tokens, estimatedCostUsd: estimateRecord(record, table).usd, billing };
}

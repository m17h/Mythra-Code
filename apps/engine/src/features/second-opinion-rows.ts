// The rows of second opinions: the run, what it found and what it used (protocol.md §5.4a, §5.4b).
// Every write is published on the task's topic, which is where a Receipt reads them.
import { engine, insertRow, type Store, upsertRow } from "@mythra/core";
import type { ReviewRun, UsageAmount } from "@mythra/protocol";
import type { TokenUsage } from "@mythra/provider-kit";
import { estimateRecord, type PricingTable } from "@mythra/usage";
import { type Attached, EngineError, parseAll, type Tx } from "./base.ts";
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

/**
 * A finding on its lines of the Receipt the review read. A reviewer can also name lines that aren't
 * in that diff, or none: then it's on no line, and its text begins with the place it named.
 */
export async function placeFinding(
  a: Attached,
  run: ReviewRun,
  f: ReadFinding,
): Promise<engine.LocatedFinding> {
  const { attemptThreadId, taskId, receiptId, id } = run;
  const own = { severity: f.severity, source: "review", reviewRunId: id, receiptId } as const;
  if (f.startLine > 0) {
    try {
      return await engine.locateFinding(a.host, { ...f, ...own, threadId: attemptThreadId });
    } catch (err) {
      const wrongPlace = err instanceof EngineError && err.code === "INVALID_PARAMS";
      if (!wrongPlace) a.log(`a finding of review ${id} couldn't be put on its lines`, err);
    }
  }
  const body = [placeWords(f), f.body].filter(Boolean).join(": ");
  return engine.unpinnedFinding({ ...own, taskId, attemptThreadId, body });
}

/** "src/a.ts, lines 4-6", as Request changes says it. Empty when it named no file. */
function placeWords({ path, startLine, endLine, side }: ReadFinding): string {
  if (startLine === 0) return path;
  const lines = startLine === endLine ? `line ${startLine}` : `lines ${startLine}-${endLine}`;
  return `${path}, ${lines}${side === "old" ? " before the change" : ""}`;
}

/**
 * Counted against the attempt, like its own turns: spending limits and the Usage page see it. The
 * record has the review's ID, which is how `attempt.totals` leaves it out of what the attempt took,
 * and how each report replaces the one before.
 */
export function putUsage(
  tx: Tx,
  run: ReviewRun,
  projectId: string,
  t: TokenUsage,
  at: string,
): void {
  const row = {
    id: run.id,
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
  };
  tx.write(upsertRow("usage_records", row, ["id"]));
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

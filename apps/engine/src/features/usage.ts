// Usage and spending limits (PLAN.md M3.14, M3.15; lifecycle.md §4.4). Usage records are written by
// core when a provider reports usage; this prices them with the maintained table, answers
// `usage.query`, serves the `usage` topic, and keeps the budgets. Only `apiKey` spend counts: a
// reached budget holds new paid turns (Q1b, Q7) and never stops a running one. Off by default.
// The topic also carries provider plan limits (M3.14, kept across restarts since M3.37) and the
// credits left on a key (M3.34).
import { randomUUID } from "node:crypto";
import type { engine } from "@mythra/core";
import type {
  AttemptTotals,
  Billing,
  Budget,
  BudgetInput,
  ProviderId,
  ThreadId,
  UsageQuery,
  UsageSummary,
} from "@mythra/protocol";
import {
  type BudgetConfig,
  dayPeriod,
  evaluateBudgets,
  PRICING_TABLE,
  type PricingTable,
  queryUsage,
  rangePeriod,
  reachedBudgetId,
  summarize,
  totalUsage,
  type UsageRecord,
} from "@mythra/usage";
import { type Attached, EngineError, notFound, type Tx } from "./base.ts";
import { ProviderCreditsReader } from "./credits.ts";
import { laterInstructions } from "./instructions.ts";
import { PlanLimits } from "./plan-limits.ts";

interface RecordRow {
  id: string;
  at: string;
  provider: string;
  model: string;
  billing: Billing;
  project_id: string | null;
  thread_id: string | null;
  turn_id: string | null;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  reasoning_tokens: number | null;
}

interface BudgetRow {
  id: string;
  scope: Budget["scope"];
  thread_id: string | null;
  limit_usd: number | null;
}

const toRecord = (r: RecordRow): UsageRecord => ({
  id: r.id,
  at: r.at,
  provider: r.provider as ProviderId,
  model: r.model,
  billing: r.billing,
  projectId: r.project_id,
  threadId: r.thread_id,
  turnId: r.turn_id,
  inputTokens: r.input_tokens,
  outputTokens: r.output_tokens,
  cachedInputTokens: r.cached_input_tokens,
  reasoningTokens: r.reasoning_tokens ?? undefined,
});

/** Budgets and the summary re-evaluate at most this often after a burst of usage reports. */
const SETTLE_MS = 200;

export class UsageFeature {
  readonly #a: Attached;
  readonly #timeZone: () => string;
  #budgets: Budget[] = [];
  #timer: (() => void) | null = null;
  /** Someone opened the topic, so its summary is kept current. */
  #opened = false;
  /** The summary last sent as a change. */
  #sent: string | null = null;
  #dayTimer: (() => void) | null = null;
  readonly #limits: PlanLimits;
  readonly #credits: ProviderCreditsReader;
  /** The bundled table plus prices a provider lists itself (OpenRouter's). */
  readonly #pricing: () => PricingTable;

  constructor(a: Attached, timeZone: () => string, pricing?: () => PricingTable) {
    this.#a = a;
    this.#pricing = pricing ?? (() => PRICING_TABLE);
    this.#limits = new PlanLimits(a);
    this.#credits = new ProviderCreditsReader(a);
    this.#timeZone = timeZone;
  }

  async attach(): Promise<void> {
    await this.#limits.attach();
    this.#budgets = await this.#evaluate();
  }

  /**
   * The budget holding a new paid turn, answered from memory inside a thread step. A daily or
   * monthly budget whose period ended no longer holds anything; it is re-evaluated right away.
   */
  /** `threadId` null: paid work outside a thread (the Find run command's model turn). */
  reachedBudgetId(turn: { billing: Billing; threadId: ThreadId | null }): string | null {
    const now = this.#a.host.ports.clock.now();
    const current = this.#budgets.filter((b) => !b.periodEnd || Date.parse(b.periodEnd) > now);
    if (current.length !== this.#budgets.length) this.#schedule();
    return reachedBudgetId(current, turn);
  }

  usageRecorded(): void {
    this.#schedule();
  }

  /** `usage.refreshCredits`: the Usage page opened. The answers arrive as deltas. */
  refreshCredits(tx: Tx): unknown {
    tx.afterCommit(() => this.#credits.refreshAll());
    return {};
  }

  /** `usage.refreshLimits`: the Usage page or Settings opened. The answers arrive as deltas. */
  refreshLimits(tx: Tx): unknown {
    tx.afterCommit(() => this.#limits.refresh());
    return {};
  }

  providerTurnEnded(provider: ProviderId, account?: string): void {
    if (!this.#a.attached) return; // recovery: nothing was read yet, so nothing shown is old
    this.#credits.turnEnded(provider);
    this.#limits.turnEnded(provider, account);
  }

  /** Whether a sign-in is at its plan limit now, by its last report (M3.38). */
  accountAtLimit(provider: ProviderId, account: string): boolean {
    return this.#limits.atLimit(provider, account);
  }

  /** Detection was published: who bills what may have changed (a switch back to a sign-in). */
  providersChanged(): void {
    this.#limits.providersChanged();
    this.#credits.providersChanged();
  }

  /** The user signed an account in (U2): its limits are read now, however fresh the last ones. */
  signedIn(provider: ProviderId, account: string): void {
    this.#limits.signedIn(provider, account);
  }

  /** A provider key was saved or removed, and detection ran again. */
  keyChanged(): void {
    this.#credits.keyChanged();
  }

  async query(params: UsageQuery): Promise<unknown> {
    const now = new Date(this.#a.host.ports.clock.now());
    const period = rangePeriod(params.range, now, this.#timeZone());
    const records = await this.#records(period.start.toISOString());
    return queryUsage(records, params, { table: this.#pricing(), timeZone: this.#timeZone(), now });
  }

  /**
   * `attempt.totals` (M4.5): the time is the attempt's own runs'; the usage its sub-agents' too. A
   * second opinion on it isn't its work: the review says what that one used.
   */
  async attemptTotals(taskId: string): Promise<{ attempts: AttemptTotals[] }> {
    const { store } = this.#a;
    const attempts = await store.all<{ id: ThreadId; runs: number; seconds: number | null }>(
      `SELECT t.id, count(r.id) AS runs,
          sum(unixepoch(r.ended_at, 'subsec') - unixepoch(r.started_at, 'subsec')) AS seconds
        FROM threads t LEFT JOIN turns r ON r.thread_id = t.id
          AND r.started_at IS NOT NULL AND r.ended_at IS NOT NULL
        WHERE t.task_id = ? AND json_extract(t.doc, '$.removedAt') IS NULL
        GROUP BY t.id ORDER BY t.created_at, t.id`,
      [taskId],
    );
    if (attempts.length === 0 && !(await store.get("SELECT 1 FROM tasks WHERE id = ?", [taskId]))) {
      throw notFound("task", taskId);
    }
    const used = await store.all<RecordRow & { attempt: string }>(
      `WITH RECURSIVE working (attempt, id) AS (
          SELECT id, id FROM threads WHERE task_id = ?
          UNION ALL
          SELECT w.attempt, t.id FROM threads t JOIN working w ON t.parent_thread_id = w.id)
        SELECT u.*, w.attempt FROM usage_records u JOIN working w ON w.id = u.thread_id
        WHERE NOT EXISTS (SELECT 1 FROM review_runs r WHERE r.id = u.id)
        ORDER BY u.at`,
      [taskId],
    );
    const told = await laterInstructions(store, taskId);
    const opts = { table: this.#pricing(), timeZone: this.#timeZone() };
    return {
      attempts: attempts.map(({ id, runs, seconds }) => ({
        threadId: id,
        runs,
        durationMs: Math.max(0, Math.round((seconds ?? 0) * 1000)),
        usage: totalUsage(used.filter((u) => u.attempt === id).map(toRecord), opts),
        instructions: told.get(id) ?? [],
      })),
    };
  }

  async topic(): Promise<engine.FeatureTopicRead> {
    this.#opened = true;
    this.#armDayEnd();
    const summary = await this.#summary();
    // Provider-reported plan limits: the last known, at once; a read over a minute old follows.
    this.#limits.refresh();
    const limits = this.#limits.list();
    this.#credits.topicOpened();
    const credits = this.#credits.list();
    return {
      snapshot: { summary, budgets: this.#budgets, limits, credits },
      interest: ["usage"],
    };
  }

  /** `limits.set`: the full list of budgets; any not listed is removed. */
  async setLimits(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { budgets } = call.args as { budgets: BudgetInput[] };
    for (const b of budgets) {
      if ((b.scope === "thread") !== (b.threadId !== undefined)) {
        throw new EngineError("INVALID_PARAMS", "a thread budget names its thread; others don't", {
          details: [{ path: ["budgets"], message: "threadId goes with scope thread only" }],
        });
      }
    }
    await this.#a.host.touchSettings(tx, call.expectRev, call.at);
    const kept: string[] = [];
    for (const b of budgets) {
      const id = b.id ?? randomUUID();
      kept.push(id);
      tx.write({
        sql: `INSERT INTO budgets (id, scope, thread_id, limit_usd, updated_at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT (id) DO UPDATE SET scope = excluded.scope, thread_id = excluded.thread_id,
                limit_usd = excluded.limit_usd, updated_at = excluded.updated_at`,
        params: [id, b.scope, b.threadId ?? null, b.limitUsd, call.at],
      });
    }
    const gone = this.#budgets.filter((b) => !kept.includes(b.id)).map((b) => b.id);
    tx.write({
      sql: `DELETE FROM budgets WHERE id NOT IN (SELECT value FROM json_each(?))`,
      params: [JSON.stringify(kept)],
    });
    for (const id of gone) tx.change({ op: "remove", ref: { type: "budget", id } }, ["usage"]);
    tx.afterCommit(() => this.refresh());
    return {};
  }

  /**
   * Today's and this month's totals. It's asked for after every usage report, so SQLite adds up the
   * month and only its sums are priced here, not each of its (many thousand) records. A sum covers
   * one model on one UTC day, over which a price doesn't change, on one side of today's start.
   */
  async #summary(): Promise<UsageSummary> {
    const now = new Date(this.#a.host.ports.clock.now());
    const monthStart = rangePeriod("month", now, this.#timeZone()).start.toISOString();
    const today = dayPeriod(now, this.#timeZone()).start.toISOString();
    const rows = await this.#a.store.all<RecordRow>(
      `SELECT min(id) AS id, min(at) AS at, provider, model, billing,
          sum(input_tokens) AS input_tokens, sum(output_tokens) AS output_tokens,
          sum(cached_input_tokens) AS cached_input_tokens, sum(reasoning_tokens) AS reasoning_tokens
        FROM usage_records WHERE day >= ? AND at >= ?
        GROUP BY day, provider, model, billing, at >= ?`,
      [monthStart.slice(0, 10), monthStart, today],
    );
    const records = rows.map(toRecord);
    return summarize(records, { table: this.#pricing(), timeZone: this.#timeZone(), now });
  }

  /** "Today" starts over at local midnight, also when nothing runs then. */
  #armDayEnd(): void {
    if (this.#dayTimer || this.#a.closed) return;
    const now = this.#a.host.ports.clock.now();
    const end = dayPeriod(new Date(now), this.#timeZone()).end.getTime();
    this.#dayTimer = this.#a.host.ports.clock.setTimer(Math.max(0, end - now), () => {
      this.#dayTimer = null;
      this.#armDayEnd();
      this.#schedule();
    });
  }

  /** Re-evaluates every budget and the summary, and publishes what changed. */
  async refresh(): Promise<void> {
    if (this.#a.closed) return;
    const summary = this.#opened ? await this.#summary() : null;
    const json = JSON.stringify(summary);
    const spend = summary && json !== this.#sent ? summary : null;
    if (spend) this.#sent = json;
    const next = await this.#evaluate();
    const before = new Map(this.#budgets.map((b) => [b.id, JSON.stringify(b)]));
    this.#budgets = next;
    const changed = next.filter((b) => before.get(b.id) !== JSON.stringify(b));
    if (changed.length === 0 && !spend) return;
    await this.#a.write((tx) => {
      if (spend) {
        const ref = { type: "usageSummary", id: this.#a.host.hostId } as const;
        tx.change({ op: "upsert", ref, value: spend }, ["usage"]);
      }
      for (const b of changed) {
        tx.change({ op: "upsert", ref: { type: "budget", id: b.id }, value: b }, ["usage"]);
      }
    });
  }

  close(): void {
    this.#limits.close();
    this.#timer?.();
    this.#timer = null;
    this.#dayTimer?.();
    this.#dayTimer = null;
  }

  #schedule(): void {
    if (this.#timer || this.#a.closed) return;
    this.#timer = this.#a.host.ports.clock.setTimer(SETTLE_MS, () => {
      this.#timer = null;
      this.refresh().catch((err) => this.#a.log("budget refresh failed", err));
    });
  }

  async #records(from: string): Promise<UsageRecord[]> {
    const rows = await this.#a.store.all<RecordRow>(
      "SELECT * FROM usage_records WHERE at >= ? ORDER BY at",
      [from],
    );
    return rows.map(toRecord);
  }

  async #evaluate(): Promise<Budget[]> {
    const rows = await this.#a.store.all<BudgetRow>("SELECT * FROM budgets ORDER BY id");
    if (rows.length === 0) return [];
    const configs: BudgetConfig[] = rows.map((r) => ({
      id: r.id,
      scope: r.scope,
      limitUsd: r.limit_usd,
      ...(r.thread_id ? { threadId: r.thread_id as ThreadId } : {}),
    }));
    const now = new Date(this.#a.host.ports.clock.now());
    const threads = configs.flatMap((c) => c.threadId ?? []);
    // Only apiKey spend counts: the month (which covers today) plus whole threads with a budget.
    const monthStart = rangePeriod("month", now, this.#timeZone()).start.toISOString();
    const rowsNeeded = await this.#a.store.all<RecordRow>(
      `SELECT * FROM usage_records WHERE billing = 'apiKey'
         AND (at >= ? OR thread_id IN (SELECT value FROM json_each(?)))`,
      [monthStart, JSON.stringify(threads)],
    );
    const statuses = evaluateBudgets(configs, rowsNeeded.map(toRecord), {
      table: this.#pricing(),
      timeZone: this.#timeZone(),
      now,
    });
    return statuses.map(({ unpricedRecords: _u, ...b }) => b);
  }
}

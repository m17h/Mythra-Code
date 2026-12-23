// The usage history (decisions/0012, PLAN M3.35): every request Claude Code and Codex logged on
// this computer, in or outside Mythra, plus Mythra's own turns the logs don't hold, with an
// estimated API cost by token kind over any range. The provider logs are read-only and indexed
// incrementally (usage-history-scan.ts); nothing leaves the computer. The budgets never read this:
// spending limits stay on Mythra's own API-key turns (usage.ts). Extra accounts (M3.38) log in their
// own folders, which are read too, and each request counts for the account whose folder holds it.
import { existsSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import {
  AccountId,
  ProviderId,
  type UsageHistory,
  type UsageHistoryQuery,
  type UsageHistorySource,
  type UsageHistoryStatus,
} from "@mythra/protocol";
import { dayKey, history, PRICING_TABLE, type PricingTable } from "@mythra/usage";
import { type Attached, EngineError } from "./base.ts";
import {
  type MythraRow,
  mythraOnly,
  projectNames,
  readGroups,
  sessionTurns,
} from "./usage-history-read.ts";
import { runScan, type ScanProgress } from "./usage-history-scan.ts";

export interface UsageHistoryOptions {
  /** Where the provider logs are (default: the user's Claude Code and Codex folders). */
  roots?: history.LogRoots | undefined;
  /** The extra accounts' folders (`<root>/<provider>/<id>`, M3.38), whose logs are read too. */
  accountsRoot?: string | undefined;
  /** The scan worker's entry (default: @mythra/usage's; the desktop bundle ships its own). */
  workerUrl?: URL | undefined;
  workers?: number | undefined;
  /** How long after start the first scan waits, so startup isn't slowed (default 3 s). */
  firstScanDelayMs?: number | undefined;
  /** How long after a turn ends its log lines are read (default 5 s). */
  afterTurnMs?: number | undefined;
  /** A query reads the logs again when the last scan ended longer ago than this (default 60 s). */
  staleAfterMs?: number | undefined;
}

const STATUS_ID = "usageHistory";
/** A turn's log lines are read this long after it ends, unless told otherwise; turns ending together share one scan. */
const AFTER_TURN_MS = 5000;
/** Scan progress is published at most this often. */
const PROGRESS_MS = 1000;

/** Where each provider's sign-in keeps its logs, inside its folder. */
const LOG_FOLDERS = { claude: ["projects"], codex: ["sessions", "archived_sessions"] } as const;

/** The logs of the user's own sign-in and of each extra account, and which account a log is. */
function accountRoots(
  base: history.LogRoots,
  accountsRoot: string | undefined,
): { roots: history.LogRoots; accountOf: (path: string) => string | null } {
  const claude = [...base.claude];
  const codex = [...base.codex];
  const owners: { dir: string; account: string }[] = [];
  for (const provider of ["claude", "codex"] as const) {
    if (accountsRoot === undefined) break;
    let ids: string[];
    try {
      ids = readdirSync(join(accountsRoot, provider), { withFileTypes: true })
        .filter((e) => e.isDirectory() && AccountId.safeParse(e.name).success)
        .map((e) => e.name);
    } catch {
      continue; // no account of this provider yet
    }
    for (const id of ids) {
      const dir = join(accountsRoot, provider, id);
      owners.push({ dir: dir + sep, account: id });
      for (const f of LOG_FOLDERS[provider])
        (provider === "claude" ? claude : codex).push(join(dir, f));
    }
  }
  return {
    roots: { claude, codex },
    accountOf: (path) => owners.find((o) => path.startsWith(o.dir))?.account ?? null,
  };
}

/** The log family that records a provider's requests here. OpenRouter runs through Codex. */
const FAMILY: Partial<Record<ProviderId, history.LogFamily>> = {
  claude: "claude-code",
  codex: "codex",
  openrouter: "codex",
};

type Indexed = ReadonlyMap<string, { requests: number; since: number }>;

export class UsageHistoryFeature {
  readonly #a: Attached;
  readonly #o: UsageHistoryOptions;
  readonly #base: history.LogRoots;
  readonly #timeZone: () => string;
  readonly #pricing: () => PricingTable;
  #status: UsageHistoryStatus = {
    state: "idle",
    files: 0,
    filesDone: 0,
    requests: 0,
    scannedAt: null,
    scanMs: null,
    error: null,
  };
  #found: Record<history.LogFamily, boolean> = { "claude-code": false, codex: false };
  /**
   * Requests and the oldest one in the index, per provider: read when the Usage page asks, and
   * again after a scan changed the index (null). It reads every row, and nothing else on the
   * engine's database runs meanwhile, so the start and the scan after each turn go without it.
   */
  #indexed: Promise<Indexed> | null = null;
  #running: Promise<void> | null = null;
  #again = false;
  /** When the last scan ended (clock ms), or null before the first. */
  #lastEnd: number | null = null;
  #timer: (() => void) | null = null;
  #stop: AbortController | null = null;
  #closed = false;
  #published = 0;

  constructor(
    a: Attached,
    o: UsageHistoryOptions,
    timeZone: () => string,
    pricing?: () => PricingTable,
  ) {
    this.#a = a;
    this.#o = o;
    this.#base = o.roots ?? history.defaultRoots();
    this.#timeZone = timeZone;
    this.#pricing = pricing ?? (() => PRICING_TABLE);
  }

  /** The folders to read now: accounts come and go between scans. */
  #roots() {
    return accountRoots(this.#base, this.#o.accountsRoot);
  }

  async attach(): Promise<void> {
    const { roots } = this.#roots();
    this.#found = {
      "claude-code": roots.claude.some((r) => existsSync(r)),
      codex: roots.codex.some((r) => existsSync(r)),
    };
    await this.#count();
    this.#later(this.#o.firstScanDelayMs ?? 3000);
  }

  status(): UsageHistoryStatus {
    return this.#status;
  }

  /** A turn ended: its provider's log has new lines. */
  providerTurnEnded(): void {
    this.#later(this.#o.afterTurnMs ?? AFTER_TURN_MS);
  }

  /** Asks for a scan: it starts now, or runs once more after the one running. */
  scan(): void {
    this.#timer?.();
    this.#timer = null;
    if (this.#closed) return;
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = this.#loop().finally(() => {
      this.#running = null;
    });
  }

  /** Resolves when no scan is running or asked for (tests). */
  async idle(): Promise<void> {
    while (this.#running) await this.#running;
  }

  close(): void {
    this.#closed = true;
    this.#timer?.();
    this.#timer = null;
    this.#stop?.abort();
  }

  #later(ms: number): void {
    if (this.#closed || this.#timer) return;
    this.#timer = this.#a.host.ports.clock.setTimer(ms, () => {
      this.#timer = null;
      this.scan();
    });
  }

  async #loop(): Promise<void> {
    do {
      this.#again = false;
      await this.#once();
    } while (this.#again && !this.#closed);
  }

  async #once(): Promise<void> {
    const clock = this.#a.host.ports.clock;
    const started = clock.now();
    const stop = new AbortController();
    this.#stop = stop;
    let error: string | null = null;
    let read = 0;
    const { roots, accountOf } = this.#roots();
    try {
      const out = await runScan(
        this.#a,
        {
          workerUrl: this.#o.workerUrl ?? history.HISTORY_WORKER_URL,
          roots,
          accountOf,
          workers: this.#o.workers,
          signal: stop.signal,
        },
        (p) => {
          read = p.files;
          this.#progress(p);
        },
      );
      this.#found = out.found;
      if (out.failures.length > 0) {
        this.#a.log(`usage history: ${out.failures.length} logs couldn't be read`, out.failures[0]);
      }
    } catch (err) {
      if (!this.#closed) {
        error = err instanceof Error ? err.message : String(err);
        this.#a.log("usage history scan failed", err);
      }
    } finally {
      this.#stop = null;
    }
    if (this.#closed) return;
    if (read > 0) await this.#count();
    this.#lastEnd = clock.now();
    const before = this.#status;
    this.#status = {
      ...before,
      state: "idle",
      scannedAt: new Date(clock.now()).toISOString(),
      scanMs: Math.max(0, Math.round(clock.now() - started)),
      error,
    };
    // A scan that read nothing changes nothing anyone sees: no delta for it.
    if (read > 0 || before.state !== "idle" || before.error !== error) await this.#publish();
  }

  #progress(p: ScanProgress): void {
    const was = this.#status.state;
    this.#status = { ...this.#status, state: "scanning", files: p.files, filesDone: p.filesDone };
    const now = this.#a.host.ports.clock.now();
    if (p.files === 0 || (was === "scanning" && now - this.#published < PROGRESS_MS)) return;
    void this.#publish();
  }

  async #publish(): Promise<void> {
    this.#published = this.#a.host.ports.clock.now();
    const value = this.#status;
    await this.#a
      .write((tx) => {
        tx.change({ op: "upsert", ref: { type: "usageHistoryStatus", id: STATUS_ID }, value }, [
          "usage",
        ]);
      })
      .catch((err) => this.#a.log("usage history status not published", err));
  }

  /** The index changed, or was just opened. Counting walks the small time index, never the rows. */
  async #count(): Promise<void> {
    this.#indexed = null;
    const row = await this.#a.store.get<{ n: number }>("SELECT count(*) AS n FROM usage_history");
    this.#status = { ...this.#status, requests: row?.n ?? 0 };
  }

  #perProvider(): Promise<Indexed> {
    const read = this.#indexed ?? this.#readIndexed();
    this.#indexed = read;
    read.catch(() => {
      if (this.#indexed === read) this.#indexed = null; // the next question asks again
    });
    return read;
  }

  async #readIndexed(): Promise<Indexed> {
    const rows = await this.#a.store.all<{ provider: string; requests: number; since: number }>(
      "SELECT provider, count(*) AS requests, min(at) AS since FROM usage_history GROUP BY provider",
    );
    return new Map(rows.map((r) => [r.provider, r]));
  }

  /**
   * `usage.history`, from the index as it is. Opening the page also reads the logs again when the
   * last scan is a minute old (sessions outside Mythra write all the time), and the status that
   * publishes tells the page to ask again. The scan starts once the answer is out: both at once
   * made the page wait twice as long.
   */
  async query(params: UsageHistoryQuery): Promise<UsageHistory> {
    const now = new Date(this.#a.host.ports.clock.now());
    const answer = await this.#read(params, now);
    const stale = this.#o.staleAfterMs ?? 60_000;
    if (!this.#running && (this.#lastEnd === null || now.getTime() - this.#lastEnd >= stale)) {
      this.#later(0);
    }
    return answer;
  }

  async #read(params: UsageHistoryQuery, now: Date): Promise<UsageHistory> {
    const timeZone = params.timeZone ?? this.#timeZone();
    const mythra = await mythraOnly(this.#a.store);
    const sources = this.#sources(mythra, await this.#perProvider());
    const oldest = sources.reduce<number | null>((m, s) => {
      const t = s.since === null ? null : Date.parse(s.since);
      return t === null ? m : m === null ? t : Math.min(m, t);
    }, null);
    let buckets: history.BucketSpan[];
    try {
      dayKey(now, timeZone);
      const period = history.historyPeriod(
        params.range,
        now,
        timeZone,
        oldest === null ? null : new Date(oldest),
      );
      buckets = history.historyBuckets(period, params.groupBy, timeZone);
    } catch (err) {
      throw new EngineError("INVALID_PARAMS", (err as Error).message, {
        details: [{ path: ["range"], message: (err as Error).message }],
      });
    }
    const groups = await readGroups(this.#a.store, buckets, await sessionTurns(this.#a.store));
    for (const r of mythra) {
      const bucket = history.bucketOf(buckets, Date.parse(r.at));
      if (bucket !== -1) groups.push({ ...r, bucket });
    }
    return history.buildHistory({
      buckets,
      groups,
      table: this.#pricing(),
      timeZone,
      groupBy: params.groupBy,
      projectName: await projectNames(this.#a.store),
      sources,
      billing: params.billing,
    });
  }

  #sources(mythra: readonly MythraRow[], indexed: Indexed): UsageHistorySource[] {
    return ProviderId.options.map((provider) => {
      const index = indexed.get(provider);
      // A turn whose provider reports no usage (Cursor, CURSOR-009) is no record of usage, and
      // Cursor keeps none on disk.
      // quirk: CURSOR-024
      const own = mythra.filter((r) => r.provider === provider && r.input + r.output > 0);
      const family = FAMILY[provider];
      const logs = (family !== undefined && this.#found[family]) || (index?.requests ?? 0) > 0;
      const times = own.map((r) => Date.parse(r.at));
      if (index) times.push(index.since);
      const outside = history.outsideBilling(provider);
      return {
        provider,
        record: logs ? "logs" : own.length > 0 ? "mythra" : "none",
        requests: (index?.requests ?? 0) + own.length,
        since: times.length > 0 ? new Date(Math.min(...times)).toISOString() : null,
        ...(outside ? { outside } : {}),
      };
    });
  }
}

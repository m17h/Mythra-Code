// The disk budget's sizes (M4.6, product.md §2.8, protocol.md §5.10b): what the worktrees Mythra
// made, the throwaway copies its checks and reviews work in, and its snapshots take on disk. Measured
// in the background, one folder at a time and off the event loop, while a client shows the `disk`
// topic (or when it asks), and kept in the database, so a restart shows the last sizes at once.
// Nobody waits for a measurement: the budget check answers from the last sizes. What can go is
// folders.ts; removing it, clean.ts.
import { overDiskBudget, type ProjectId, type QueryName } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import type { CommandCall, DiskPort, FeatureTopicRead } from "../engine/ports.ts";
import { loadSettings } from "../engine/rows.ts";
import { Halted } from "../engine/support.ts";
import { Tx } from "../engine/tx.ts";
import { upsertRow } from "../store/sql.ts";
import { type CleanTarget, cleanWorktrees } from "./clean.ts";
import { managedWorktrees, placed, previewFolders, type Worktree } from "./folders.ts";
import {
  isDue,
  MEASURE_AGAIN,
  type Measured,
  NO_SIZES,
  type Size,
  type Sizes,
  settle,
  usageOf,
} from "./sizes.ts";

/** While a client shows the sizes, it looks this often for folders that changed. A look is one read. */
const LOOK_MS = 60_000;
/** Free space moves all the time; a change smaller than this isn't news on its own. */
const FREE_STEP = 256 * 1024 * 1024;
/** The sizes' row in `meta`. */
const KEY = "disk";

interface Repo {
  id: string;
  path: string;
  changedAt: number;
}

export class DiskService implements DiskPort {
  readonly #core: EngineCore;
  readonly #stop = new AbortController();
  #sizes: Sizes = NO_SIZES;
  #measuring = false;
  /** `disk.measure`: every folder, not only the ones due. */
  #all = false;
  /** Asked to look again while looking. */
  #again = false;
  #running: Promise<void> | null = null;
  #timer: (() => void) | null = null;
  #cleaning: Promise<unknown> | null = null;
  /** What clients were last sent, to say nothing when nothing changed. */
  #told = "";

  constructor(core: EngineCore) {
    this.#core = core;
  }

  async attach(): Promise<void> {
    const row = await this.#core.store.get<{ value: string }>(
      "SELECT value FROM meta WHERE key = ?",
      [KEY],
    );
    if (row) this.#sizes = { ...NO_SIZES, ...(JSON.parse(row.value) as Partial<Sizes>) };
  }

  async topic(): Promise<FeatureTopicRead> {
    const there = (await managedWorktrees(this.#core.store)).map(measured);
    this.#wake();
    this.#lookLater();
    const usage = usageOf(this.#sizes, there, this.#measuring);
    return { snapshot: { usage }, interest: ["disk"] };
  }

  async overBudget(more: { projectId: ProjectId; count: number }) {
    const { settings } = await loadSettings(this.#core.store, this.#core.worktreeRoots);
    const budget = settings.worktrees.diskBudgetBytes;
    if (budget === undefined) return null;
    const there = (await managedWorktrees(this.#core.store)).map(measured);
    return overDiskBudget(usageOf(this.#sizes, there, false), budget, more);
  }

  async prepare(call: Omit<CommandCall, "prepared">): Promise<unknown> {
    if (call.method !== "disk.clean") return undefined;
    const { worktrees } = call.args as { worktrees: CleanTarget[] };
    const stopping = () => this.#stop.signal.aborted;
    const work = cleanWorktrees(this.#core, worktrees, { opId: call.commandId, stopping });
    this.#cleaning = work.catch(() => {});
    try {
      return await work;
    } finally {
      this.#cleaning = null;
      this.#wake();
    }
  }

  async command(call: CommandCall, tx: Tx): Promise<unknown> {
    if (call.method === "disk.clean") return call.prepared;
    this.#all = true;
    tx.afterCommit(() => this.#wake());
    return {};
  }

  async query(_method: QueryName): Promise<unknown> {
    return previewFolders(this.#core, this.#sizes.worktrees);
  }

  activeWork(): number {
    return this.#cleaning ? 1 : 0;
  }

  async close(): Promise<void> {
    this.#stop.abort();
    this.#timer?.();
    await Promise.all([this.#running, this.#cleaning]);
  }

  // ── Measuring ───────────────────────────────────────────────────────────────────────────────

  /** Looks again in a minute, for as long as a client shows the sizes. */
  #lookLater(): void {
    this.#timer?.();
    this.#timer = this.#core.ports.clock.setTimer(LOOK_MS, () => {
      this.#timer = null;
      if (!this.#core.bus.topics().some((t) => t.topic === "disk")) return;
      this.#wake();
      this.#lookLater();
    });
  }

  #wake(): void {
    if (this.#stop.signal.aborted) return;
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#again = false;
    this.#running = this.#look()
      .catch((err) => {
        this.#measuring = false;
        if (!(err instanceof Halted)) this.#core.log("measuring disk use failed", err);
      })
      .finally(() => {
        this.#running = null;
        if (this.#again) this.#wake();
      });
  }

  /** Measures what's due, publishing after each folder, so the numbers fill in while it works. */
  async #look(): Promise<void> {
    const { store, ports } = this.#core;
    const signal = this.#stop.signal;
    const all = this.#all;
    this.#all = false;
    const now = ports.clock.now();
    const worktrees = await managedWorktrees(store);
    const repos = await snapshotRepos(store);
    const dueWorktrees = worktrees.filter(
      (w) =>
        placed(w.checkout) &&
        (all ||
          isDue(this.#sizes.worktrees[w.checkout.id], w.changedAt, now, MEASURE_AGAIN.worktree)),
    );
    const dueRepos = repos.filter(
      (r) => all || isDue(this.#sizes.snapshots[r.id], r.changedAt, now, MEASURE_AGAIN.snapshots),
    );
    const work = dueWorktrees.length + dueRepos.length > 0;
    await this.#free(work || all);
    this.#measuring = work;
    await this.#publish(worktrees, repos);
    for (const w of dueWorktrees) {
      const size = await this.#count([w.checkout.path], signal);
      if (signal.aborted) return;
      if (!size) continue;
      this.#sizes = {
        ...this.#sizes,
        worktrees: { ...this.#sizes.worktrees, [w.checkout.id]: size },
      };
      await this.#publish();
    }
    for (const r of dueRepos) {
      const bytes = await ports.git.snapshotBytes?.(r.path, `${this.#core.hostId}.`, signal);
      if (signal.aborted) return;
      const size =
        typeof bytes === "number" ? { bytes, complete: true, at: ports.clock.now() } : null;
      if (!size) continue;
      this.#sizes = { ...this.#sizes, snapshots: { ...this.#sizes.snapshots, [r.id]: size } };
      await this.#publish();
    }
    // Empty but for the moments something works in one, so they're always counted.
    const copies = await this.#count(ports.features.checks.copiesDirs ?? [], signal);
    if (signal.aborted) return;
    this.#sizes = { ...this.#sizes, copies: copies ?? this.#sizes.copies };
    if (work || this.#sizes.measuredAt === null) {
      this.#sizes = { ...this.#sizes, measuredAt: ports.clock.now() };
    }
    this.#measuring = false;
    await this.#publish();
  }

  /** What folders take together; null when nothing here can count. */
  async #count(dirs: readonly string[], signal: AbortSignal): Promise<Size | null> {
    const { git, clock } = this.#core.ports;
    if (!git.folderBytes || dirs.length === 0) return null;
    const size = { bytes: 0, complete: true };
    for (const dir of dirs) {
      const r = await git.folderBytes(dir, signal);
      size.bytes += r.bytes;
      size.complete &&= r.complete;
    }
    return { ...size, at: clock.now() };
  }

  async #free(news: boolean): Promise<void> {
    const { settings } = await loadSettings(this.#core.store, this.#core.worktreeRoots);
    const free = (await this.#core.ports.git.freeBytes?.(settings.worktrees.root)) ?? null;
    const last = this.#sizes.freeBytes;
    const moved =
      free === null || last === null ? free !== last : Math.abs(free - last) >= FREE_STEP;
    if (news || moved) this.#sizes = { ...this.#sizes, freeBytes: free };
  }

  /** Keeps the sizes and sends them, when anything a client sees changed. */
  async #publish(known?: Worktree[], repos?: Repo[]): Promise<void> {
    const core = this.#core;
    const there = (known ?? (await managedWorktrees(core.store))).map(measured);
    let sizes = settle(this.#sizes, there);
    if (repos) {
      const ids = new Set(repos.map((r) => r.id));
      const snapshots = Object.entries(sizes.snapshots).filter(([id]) => ids.has(id));
      sizes = { ...sizes, snapshots: Object.fromEntries(snapshots) };
    }
    this.#sizes = sizes;
    const usage = usageOf(sizes, there, this.#measuring);
    const told = JSON.stringify(usage);
    if (told === this.#told || this.#stop.signal.aborted) return;
    this.#told = told;
    const tx = new Tx();
    tx.write(upsertRow("meta", { key: KEY, value: JSON.stringify(sizes) }, ["key"]));
    const ref = { type: "diskUsage" as const, id: core.hostId };
    tx.change({ op: "upsert", ref, value: usage }, ["disk"]);
    await core.commit(tx);
  }
}

const measured = (w: Worktree): Measured => ({
  id: w.checkout.id,
  projectId: w.checkout.projectId,
  changedAt: w.changedAt,
});

/** Every project Mythra keeps snapshots in, with when it last took one. */
async function snapshotRepos(store: EngineCore["store"]): Promise<Repo[]> {
  const rows = await store.all<{ id: string; path: string; at: string }>(
    `SELECT p.id AS id, p.path AS path, max(s.captured_at) AS at FROM snapshots s
       JOIN checkouts c ON c.id = s.checkout_id JOIN projects p ON p.id = c.project_id
      WHERE p.kind = 'git' AND p.state = 'ready' GROUP BY p.id`,
  );
  return rows.map((r) => ({ id: r.id, path: r.path, changedAt: Date.parse(r.at) }));
}

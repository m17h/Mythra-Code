// Settings › Updates: the programs providers run on (Claude Code, Codex), their newest versions,
// and updating one the way the user installed it. Looking changes nothing. An update is one child
// this engine spawned and owns, with a time limit; its output is kept in memory. Nothing here signs
// anyone in or out, asks for administrator rights, or writes a provider's settings or credentials.
import { homedir } from "node:os";
import type { engine } from "@mythra/core";
import { type ExitInfo, type Spawner, stripAnsi } from "@mythra/exec";
import type { ProgramUpdate, ProgramUpdateRun, ProviderId } from "@mythra/protocol";
import { type InstalledProgram, olderVersion } from "@mythra/provider-kit";
import { type Attached, invalidState, notFound, type Tx, unsupported } from "./base.ts";

export interface ProgramUpdatesDeps {
  /** Re-detects a provider: its program changed, so its models and abilities may have too. */
  changed(provider: ProviderId): Promise<void>;
  /** Asks for newest versions; tests and the UI harness never reach the network. */
  fetch?: typeof fetch | undefined;
  /** How long an update may take (default 10 minutes). */
  timeoutMs?: number | undefined;
}

type Program = ReturnType<engine.ProviderProgramsPort["list"]>[number];

interface Known {
  installed: InstalledProgram | null;
  latest: string | null;
  latestAt: number;
  problem: string | null;
  run: ProgramUpdateRun | null;
}

/** How often opening the section asks for the newest versions. The button always asks. */
const ASK_EVERY_MS = 60 * 60_000;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;
/** Of the output, the end is what says how it went. */
const LOG_CHARS = 16 * 1024;
const PUBLISH_EVERY_MS = 200;
/** For the first start of a new version, which waits for the virus scanner. quirk: PLATFORM-049 */
const FIRST_START_MS = 60_000;

const UNKNOWN: Known = { installed: null, latest: null, latestAt: 0, problem: null, run: null };
const minutes = (ms: number) => {
  const n = Math.max(1, Math.round(ms / 60_000));
  return n === 1 ? "a minute" : `${n} minutes`;
};

/** Terminal output as it would read: no codes, and a line a progress bar redrew as it ended. */
function readable(raw: string): string {
  const lines = stripAnsi(raw).visible.replaceAll("\r\n", "\n").split("\n");
  const text = lines.map((l) => l.replace(/\r+$/, "").split("\r").at(-1) ?? "").join("\n");
  return text.slice(-LOG_CHARS);
}

/** An update this engine runs, and its process, which may outlive the update. */
interface Live {
  stop: AbortController;
  child: Promise<unknown>;
}

export class ProgramUpdatesFeature {
  readonly #a: Attached;
  readonly #spawner: Spawner;
  readonly #o: ProgramUpdatesDeps;
  readonly #known = new Map<ProviderId, Known>();
  #looking: Promise<void> | null = null;
  readonly #live = new Set<{ stop(): void; done: Promise<void> }>();
  #closed = false;

  constructor(a: Attached, spawner: Spawner, o: ProgramUpdatesDeps) {
    this.#a = a;
    this.#spawner = spawner;
    this.#o = o;
  }

  async topic(): Promise<engine.FeatureTopicRead> {
    void this.#look(false);
    return { snapshot: { updates: this.#status() }, interest: ["updates"] };
  }

  async query(method: string, params: unknown): Promise<{ running: number }> {
    if (method !== "updates.agents") throw unsupported(method);
    const program = this.#program((params as { provider: ProviderId }).provider);
    return { running: await this.#agents(program) };
  }

  async command(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    if (call.method === "updates.check") {
      tx.afterCommit(() => void this.#look(true));
      return {};
    }
    if (call.method !== "updates.run") throw unsupported(call.method);
    const args = call.args as { provider: ProviderId; whileRunning?: boolean };
    const program = this.#program(args.provider);
    const known = this.#of(program.provider);
    const { installed, latest } = known;
    const { name } = program;
    if (known.run?.state === "running") {
      throw invalidState("updating", `${name} is already being updated.`);
    }
    if (!installed?.run || !latest || !olderVersion(installed.version, latest)) {
      throw invalidState("nothingToUpdate", `There's no update of ${name} Mythra can run.`);
    }
    const agents = await this.#agents(program);
    if (agents > 0 && (!installed.sideBySide || !args.whileRunning)) {
      const why = installed.sideBySide ? "" : " This update replaces its files, so wait for them.";
      throw invalidState("agentsRunning", `Agents are working on ${name}.${why}`);
    }
    known.run = {
      state: "running",
      startedAt: this.#a.now(),
      endedAt: null,
      from: installed.version,
      to: null,
      problem: null,
      log: "",
    };
    this.#change(tx);
    tx.afterCommit(() => this.#start(program, known, installed));
    return {};
  }

  /** An update keeps the engine from idling; it has a time limit. */
  activeWork(): number {
    return this.#live.size;
  }

  /** Engine stop: an update still running ends with it. */
  async close(): Promise<void> {
    this.#closed = true;
    for (const l of this.#live) l.stop();
    await Promise.all([...this.#live].map((l) => l.done));
  }

  get #programs(): engine.ProviderProgramsPort {
    const p = this.#a.host.ports.providers.programs;
    if (!p) throw unsupported("updating the providers' programs");
    return p;
  }

  #program(provider: ProviderId): Program {
    const p = this.#programs.list().find((x) => x.provider === provider);
    if (!p) throw notFound("program of", provider);
    return p;
  }

  #of(provider: ProviderId): Known {
    let known = this.#known.get(provider);
    if (!known) {
      known = { ...UNKNOWN };
      this.#known.set(provider, known);
    }
    return known;
  }

  async #agents(p: Program): Promise<number> {
    const marks = p.providers.map(() => "?").join(", ");
    const row = await this.#a.store.get<{ n: number }>(
      `SELECT count(*) AS n FROM turns WHERE status IN ('starting', 'running', 'stopping')
         AND json_extract(doc, '$.binding.provider') IN (${marks})`,
      [...p.providers],
    );
    return Number(row?.n ?? 0);
  }

  #status() {
    const programs = this.#programs.list().map(({ provider, name }): ProgramUpdate => {
      const { installed: i, latest, latestAt, problem, run } = this.#of(provider);
      return {
        provider,
        name,
        installed: i?.version ?? null,
        method: i?.method ?? null,
        path: i?.path ?? null,
        latest,
        latestAt: latest ? new Date(latestAt).toISOString() : null,
        newer: !!i && !!latest && olderVersion(i.version, latest),
        runnable: !!i?.run,
        command: i?.command ?? null,
        note: i?.note ?? null,
        agents: i?.sideBySide ? "finish" : "block",
        problem,
        run: run ? { ...run } : null,
      };
    });
    return { checking: this.#looking !== null, programs };
  }

  #change(tx: Tx): void {
    const ref = { type: "programUpdates" as const, id: this.#a.host.hostId };
    tx.change({ op: "upsert", ref, value: this.#status() }, ["updates"]);
  }

  async #publish(): Promise<void> {
    await this.#a
      .write((tx) => this.#change(tx))
      .catch((err) => this.#a.log("publishing the program updates failed", err));
  }

  /** Looks at every program again; `ask` also asks for the newest versions, however recent. */
  async #look(ask: boolean): Promise<void> {
    if (this.#looking) {
      if (!ask) return;
      await this.#looking;
    }
    if (this.#closed) return;
    this.#looking ??= this.#lookAll(ask)
      .catch((err) => this.#a.log("looking for program updates failed", err))
      .finally(() => {
        this.#looking = null;
      });
    await this.#publish();
    await this.#looking;
    await this.#publish();
  }

  async #lookAll(ask: boolean): Promise<void> {
    await Promise.all(
      this.#programs.list().map(async ({ provider, name }) => {
        const known = this.#of(provider);
        if (known.run?.state === "running") return;
        const before = known.installed?.method;
        const installed = await this.#programs.inspect(provider);
        // One that began meanwhile says itself what's installed when it ends.
        if (this.#busy(known)) return;
        known.installed = installed;
        if (!installed) return;
        const now = this.#a.host.ports.clock.now();
        const recent = known.latest !== null && now - known.latestAt < ASK_EVERY_MS;
        if (recent && !ask && before === installed.method) return;
        try {
          known.latest = await installed.latest(this.#o.fetch ?? globalThis.fetch);
          known.latestAt = now;
          known.problem = null;
        } catch (err) {
          this.#a.log(`asking for the newest ${name} failed`, err);
          known.problem = "Couldn't find out which version is the newest. Check your connection.";
        }
      }),
    );
  }

  #busy(known: Known): boolean {
    return known.run?.state === "running";
  }

  #start(program: Program, known: Known, installed: InstalledProgram): void {
    const live: Live = { stop: new AbortController(), child: Promise.resolve() };
    const done = this.#update(program, known, installed, live)
      .then(() => live.child)
      .then(() => {})
      .catch((err) => this.#a.log(`updating ${program.name} failed`, err))
      .finally(() => this.#live.delete(entry));
    const entry = { stop: () => live.stop.abort(), done };
    this.#live.add(entry);
  }

  async #update(p: Program, known: Known, before: InstalledProgram, live: Live) {
    const run = known.run as ProgramUpdateRun;
    const host = this.#a.host;
    let problem: string | null;
    try {
      if (before.sideBySide) {
        problem = await this.#install(p, known, before, run, live);
      } else {
        problem = await this.#programs.hold(p.providers, async (release) => {
          await host.renewSessions(p.providers);
          if (this.#programs.openSessions(p.providers) > 0) {
            return `${p.name} is still in use by another task in Mythra. Try again when it's done.`;
          }
          await release();
          return this.#install(p, known, before, run, live);
        });
      }
    } catch (err) {
      this.#a.log(`updating ${p.name} failed`, err);
      problem = `Mythra couldn't run the update (${err instanceof Error ? err.message : err}).`;
    }
    run.state = problem ? "failed" : "succeeded";
    run.problem = problem;
    run.to = known.installed?.version ?? null;
    run.endedAt = this.#a.now();
    if (this.#closed) return;
    await this.#publish();
    // Threads take the new version on their next turn, and models and abilities follow it.
    if (before.sideBySide) await host.renewSessions(p.providers);
    for (const provider of p.providers) await this.#o.changed(provider);
  }

  /** Runs the update and looks at what's installed after it. Why it didn't work, or null. */
  async #install(
    p: Program,
    known: Known,
    before: InstalledProgram,
    run: ProgramUpdateRun,
    live: Live,
  ): Promise<string | null> {
    const stop = live.stop.signal;
    const look = () => this.#programs.inspect(p.provider, FIRST_START_MS);
    const newer = (x: InstalledProgram | null) => !!x && olderVersion(before.version, x.version);
    let markFinished = () => {};
    const finished = new Promise<"finished">((resolve) => {
      markFinished = () => resolve("finished");
    });
    const child = this.#child(before, run, stop, () => {
      // Only one that installs beside the old version may still be busy: nothing waits for its files.
      if (before.sideBySide && this.#programs.finished(p.provider, run.log)) markFinished();
    });
    live.child = child;
    // Done once the new version answers, not once a slow exit ends. quirk: CLAUDE-088
    if ((await Promise.race([child, finished])) === "finished") {
      const now = await look();
      if (newer(now)) {
        known.installed = now;
        return null;
      }
    }
    const ended = await child;
    if (stop.aborted) return "Mythra closed while it was updating.";
    const after = await look();
    known.installed = after;
    if (newer(after)) return null;
    if (ended === "late") {
      const limit = minutes(this.#o.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      return `It took longer than ${limit}, so Mythra stopped it.`;
    }
    const said = this.#programs.explain(p.provider, run.log);
    if (!after) {
      return `${said ? `${said} ` : ""}${p.name} no longer starts. Install it again by hand.`;
    }
    if (ended.kind === "error") return `Mythra couldn't start the update (${ended.message}).`;
    if (ended.code !== 0) return said ?? `The update stopped with an error (code ${ended.code}).`;
    return `The update ran, but version ${after.version} is still installed. The new one may not have reached ${after.method} yet.`;
  }

  async #child(
    before: InstalledProgram,
    run: ProgramUpdateRun,
    stop: AbortSignal,
    printed: () => void,
  ): Promise<ExitInfo | "late"> {
    if (!before.run) return { kind: "error", message: "no command" };
    const { command, env, cwd } = before.run;
    const proc = this.#spawner.spawn({
      command,
      cwd: cwd || homedir(),
      // The folder it starts in never supplies the program. quirk: CLAUDE-059
      env: { ...env, NoDefaultCurrentDirectoryInExePath: "1" },
    });
    let raw = "";
    let publishing: ReturnType<typeof setTimeout> | null = null;
    const show = () => {
      publishing = null;
      run.log = readable(raw);
    };
    const reader = () => {
      const decoder = new TextDecoder();
      return (chunk: Buffer) => {
        // Twice what's shown, so terminal codes at the cut never reach it.
        raw = (raw + decoder.decode(chunk, { stream: true })).slice(-2 * LOG_CHARS);
        publishing ??= setTimeout(() => {
          show();
          printed();
          void this.#publish();
        }, PUBLISH_EVERY_MS);
      };
    };
    proc.onStdout(reader());
    proc.onStderr(reader());
    const kill = () => void proc.killTree();
    if (stop.aborted) kill();
    stop.addEventListener("abort", kill);
    let late = false;
    const limit = setTimeout(() => {
      late = true;
      kill();
    }, this.#o.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      const info = await proc.exited;
      return late ? "late" : info;
    } finally {
      clearTimeout(limit);
      if (publishing) clearTimeout(publishing);
      show();
      stop.removeEventListener("abort", kill);
    }
  }
}

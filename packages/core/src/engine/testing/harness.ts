// Engine test harness: a real engine on a temp data dir, the scripted fake provider (its own process
// only for a script that needs one) behind the adapter port, and helpers to dispatch commands and
// wait for state.
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Gh } from "@mythra/git";
import { initRepo } from "@mythra/git/testing";
import {
  type BillingChoice,
  type CommandName,
  type DeskEntry,
  type Principal,
  Scope,
  type ThreadSnapshot,
  type TopicName,
  type Turn,
} from "@mythra/protocol";
import {
  buildProviderEnv,
  createFakeAdapter,
  createProcessLauncher,
  type FakeScript,
  type OpenOptions,
  type ProviderAdapter,
  type ProviderSession,
  type TurnSend,
} from "@mythra/provider-kit";
import { DB_WORKER, newStore } from "../../store/testing/new-store.ts";
import type { UsageCountsPort } from "../../usage-counts/reporter.ts";
import type { DispatchReply } from "../bus.ts";
import { createEngine, type Engine } from "../engine.ts";
import type { ClockPort } from "../ports.ts";
import { type AdapterProviderPort, createAdapterProviderPort } from "../providers.ts";
import { FAKE_HOME_ENV, FakeSignIn, withAccounts } from "./fake-accounts.ts";
import { leavesFolders } from "./leaves-folders.ts";

export { until } from "./until.ts";

export interface Counts {
  opens: number;
  sends: number;
  responds: number;
  steers: number;
  /** Every send's input, as the adapter got it (images included). */
  sent: TurnSend[];
  /** The working folder of every session opened or resumed, in order. */
  cwds: string[];
  /** Every open or resume in order: the session resumed, the account folder, the instructions. */
  opened: { resume: string | null; home: string | null; instructions: string[] }[];
}

function counted(
  adapter: ProviderAdapter,
  counts: Counts,
  gate: () => Promise<void>,
): ProviderAdapter {
  const wrap = (s: ProviderSession): ProviderSession => ({
    get init() {
      return s.init;
    },
    send(input) {
      counts.sends++;
      counts.sent.push(input);
      return s.send(input);
    },
    ...(s.steer
      ? {
          steer(input: TurnSend) {
            counts.steers++;
            return s.steer?.(input) ?? Promise.reject(new Error("no steer"));
          },
        }
      : {}),
    interrupt: () => s.interrupt(),
    get sessionGrants() {
      return s.sessionGrants ?? [];
    },
    respond(id, answer) {
      counts.responds++;
      return s.respond(id, answer);
    },
    close: () => s.close(),
  });
  return {
    ...adapter,
    detect: (ctx) => adapter.detect(ctx),
    models: (ctx) => adapter.models(ctx),
    capabilities: (m, a) => adapter.capabilities(m, a),
    open: async (o) => {
      counts.opens++;
      counts.cwds.push(o.cwd);
      counts.opened.push(openedAs(null, o));
      await gate();
      return wrap(await adapter.open(o));
    },
    resume: async (id, o) => {
      counts.opens++;
      counts.cwds.push(o.cwd);
      counts.opened.push(openedAs(id, o));
      return wrap(await adapter.resume(id, o));
    },
  };
}

const openedAs = (resume: string | null, o: OpenOptions): Counts["opened"][number] => ({
  resume,
  home: o.env[FAKE_HOME_ENV] ?? null,
  instructions: [...(o.instructions ?? [])],
});

/**
 * A provider that bills either the user's sign-in or an API key (decisions/0011): one scripted fake
 * per billing, picked by the choice detection and each open carry.
 */
function billingChoice(signIn: ProviderAdapter, apiKey: ProviderAdapter): ProviderAdapter {
  const pick = (b: BillingChoice | undefined) => (b === "apiKey" ? apiKey : signIn);
  return {
    ...signIn,
    detect: async (ctx) => ({
      ...(await pick(ctx.billing).detect(ctx)),
      billingOptions: { selected: ctx.billing ?? "subscription", signInLabel: "Your fake sign-in" },
    }),
    models: (ctx) => pick(ctx.billing).models(ctx),
    open: (o) => pick(o.billing).open(o),
    resume: (id, o) => pick(o.billing).resume(id, o),
  };
}

export const principal = (name = "test"): Principal => ({
  id: `local:${name}`,
  kind: "local",
  scopes: [...Scope.options],
});

export const BINDING = { provider: "codex", model: "fake-model", permissionMode: "ask" } as const;

export class Harness {
  readonly dataDir: string;
  readonly projectDir: string;
  readonly counts: Counts = {
    opens: 0,
    sends: 0,
    responds: 0,
    steers: 0,
    sent: [],
    cwds: [],
    opened: [],
  };
  /** With `accounts`: where extra accounts' folders go, and the user's own sign-in's folder. */
  readonly accountsRoot: string | null;
  /** With `accounts`: the login `codex` runs when the user signs in. */
  readonly signIn = new FakeSignIn();
  readonly mainHome: string;
  providers!: AdapterProviderPort;
  readonly errors: unknown[] = [];
  engine!: Engine;
  readonly #script: FakeScript;
  /** A second fake provider, registered as `claude` (hand-off between providers). */
  readonly #claude: FakeScript | undefined;
  /** With this, `codex` offers a billing choice: `#script` bills the sign-in, this the API key. */
  readonly #apiKey: FakeScript | undefined;
  /** The script sessions on an extra account play (M3.38); `#script` otherwise. */
  readonly #extra: FakeScript | undefined;
  /** The GitHub CLI; without one, every call fails (never the real `gh`). */
  readonly #gh: Gh;
  readonly #clock: ClockPort | undefined;
  readonly #usageCounts: UsageCountsPort | undefined;
  #setsUpGit: boolean;
  #gate: Promise<void> = Promise.resolve();

  private constructor(
    script: FakeScript,
    root: string,
    o: {
      claude?: FakeScript | undefined;
      apiKey?: FakeScript | undefined;
      accounts?: boolean | FakeScript | undefined;
      gh?: Gh | undefined;
      clock?: ClockPort | undefined;
      setsUpGit?: boolean | undefined;
      usageCounts?: UsageCountsPort | undefined;
    },
  ) {
    this.#setsUpGit = o.setsUpGit ?? false;
    this.#clock = o.clock;
    this.#usageCounts = o.usageCounts;
    this.#script = script;
    this.#extra = typeof o.accounts === "object" ? o.accounts : undefined;
    this.#gh = o.gh ?? { run: () => Promise.reject(new Error("no gh in this test")) };
    this.#claude = o.claude;
    this.#apiKey = o.apiKey;
    this.dataDir = join(root, "data");
    this.projectDir = join(root, "project");
    this.accountsRoot = o.accounts ? join(root, "accounts") : null;
    this.mainHome = join(root, "main-home");
    mkdirSync(this.projectDir, { recursive: true });
    mkdirSync(this.mainHome, { recursive: true });
  }

  static async start(
    script: FakeScript,
    o: {
      git?: boolean;
      claude?: FakeScript;
      apiKey?: FakeScript;
      /** Extra accounts for `codex`; a script here is what their sessions play. */
      accounts?: boolean | FakeScript;
      gh?: Gh;
      clock?: ClockPort;
      /** Makes added folders repositories, as Mythra does. Off, a test's plain folder stays one. */
      setsUpGit?: boolean;
      usageCounts?: UsageCountsPort;
    } = {},
  ): Promise<Harness> {
    const h = new Harness(script, mkdtempSync(join(tmpdir(), "mythra-engine-")), o);
    if (o.git) {
      writeFileSync(join(h.projectDir, "README.md"), "# test\n");
      initRepo(h.projectDir, { config: "" });
    } else writeFileSync(join(h.projectDir, "notes.txt"), "hello\n");
    await h.boot();
    return h;
  }

  /** `setsUpGit`: from now on, as in `start`. */
  async boot(o: { setsUpGit?: boolean } = {}): Promise<void> {
    this.#setsUpGit = o.setsUpGit ?? this.#setsUpGit;
    const signIn = createFakeAdapter({ script: this.#script, closeGraceMs: 300, local: true });
    const choice = this.#apiKey
      ? billingChoice(
          signIn,
          createFakeAdapter({ script: this.#apiKey, closeGraceMs: 300, local: true }),
        )
      : signIn;
    const extra = this.#extra
      ? createFakeAdapter({ script: this.#extra, closeGraceMs: 300, local: true })
      : null;
    const codex = this.accountsRoot
      ? withAccounts(choice, this.mainHome, extra, this.signIn)
      : choice;
    const providers = createAdapterProviderPort({
      adapters: {
        codex: counted(codex, this.counts, () => this.#gate),
        ...(this.#claude
          ? { claude: createFakeAdapter({ script: this.#claude, closeGraceMs: 300, local: true }) }
          : {}),
      },
      launcher: createProcessLauncher(),
      env: buildProviderEnv({ parent: process.env }),
      ...(this.accountsRoot ? { accountsRoot: this.accountsRoot } : {}),
    });
    await providers.refresh();
    this.providers = providers;
    await newStore(this.dataDir);
    this.engine = await createEngine({
      dataDir: this.dataDir,
      providers,
      land: { gh: this.#gh },
      ...(this.#setsUpGit ? {} : { git: leavesFolders() }),
      ...(this.#clock ? { clock: this.#clock } : {}),
      ...(this.#usageCounts ? { usageCounts: this.#usageCounts } : {}),
      exec: { isAlive: async () => false, killTree: async () => {} },
      storeWorkerUrl: DB_WORKER,
      onError: (message, err) => this.errors.push({ message, err }),
    });
  }

  /** An account's sign-in ended (M3.38): it is detected again and the providers topic shows it. */
  async signedIn(provider: "codex", accountId: string): Promise<void> {
    await this.providers.accounts.refresh(provider, accountId);
    await this.engine.providersChanged();
  }

  /** Session opens wait until the returned function is called (a provider slow to start). */
  holdOpens(): () => void {
    let release = () => {};
    this.#gate = new Promise((r) => {
      release = r;
    });
    return () => {
      release();
      this.#gate = Promise.resolve();
    };
  }

  /** A crash: everything stops, nothing more is written; then a new engine on the same data. */
  async crashAndRestart(): Promise<void> {
    await this.engine.halt();
    await this.boot();
  }

  dispatch(
    method: CommandName | string,
    args: unknown,
    o: { expectRev?: number; id?: string; as?: Principal } = {},
  ): Promise<DispatchReply> {
    const cmd = {
      id: o.id ?? randomUUID(),
      ...(o.expectRev === undefined ? {} : { expectRev: o.expectRev }),
    };
    return this.engine.dispatch(o.as ?? principal(), { method, params: { cmd, args } });
  }

  /** Dispatches and returns `result.result`; throws the RPC error otherwise. */
  async ok<T = Record<string, string>>(
    method: CommandName,
    args: unknown,
    o: { expectRev?: number; id?: string } = {},
  ): Promise<T> {
    const r = await this.dispatch(method, args, o);
    if (!r.ok) throw new Error(`${method}: ${r.error.message} (${JSON.stringify(r.error.data)})`);
    return (r.result as { result: T }).result;
  }

  async snapshot<T>(topic: TopicName, params: Record<string, string> = {}): Promise<T> {
    return (await this.engine.snapshot(topic, params)).snapshot as T;
  }

  thread(threadId: string): Promise<ThreadSnapshot> {
    return this.snapshot<ThreadSnapshot>("thread", { threadId });
  }

  async desk(): Promise<DeskEntry[]> {
    return (await this.snapshot<{ entries: DeskEntry[] }>("desk")).entries;
  }

  async turn(threadId: string, turnId: string): Promise<Turn> {
    const t = (await this.thread(threadId)).turns.find((x) => x.id === turnId);
    if (!t) throw new Error(`turn ${turnId} not in the thread snapshot`);
    return t;
  }

  async project(): Promise<string> {
    return (await this.ok<{ projectId: string }>("project.add", { path: this.projectDir }))
      .projectId;
  }

  /** Creates a thread in the project folder, optionally with a first message. */
  async newThread(projectId: string, text?: string, checkout: object = { kind: "projectFolder" }) {
    return this.ok<{ threadId: string; taskId: string; turnId: string | null }>("thread.create", {
      projectId,
      binding: BINDING,
      checkout,
      ...(text === undefined ? {} : { message: { text } }),
    });
  }

  async close(): Promise<void> {
    await this.engine.close();
    rmSync(join(this.dataDir, ".."), { recursive: true, force: true, maxRetries: 5 });
  }
}

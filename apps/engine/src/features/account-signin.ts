// Signing in to a provider from Mythra (M3.38, U2): the user's own sign-in or an extra account's, by
// the provider's own subscription login (never an API-key one, never a logout). Only the user's
// click starts one. The user signs in on the provider's page, in their browser: Mythra never sees a
// password. A login that is a command runs in a terminal the user can open (`terminal.input`,
// `terminal.resize`; its text is on the `output` topic); one the adapter runs itself gives a page,
// which the engine opens.
//
// Clients follow a sign-in on the `providers` topic (`ProviderInfo.signIns`). It's `done` only once
// the login exited well and a detection made after that says so: an account that was ready all
// along proves nothing. Whatever holds the sign-in before it is let go of first, except a turn that
// runs. A cancelled or failed login leaves the sign-in there was, and the account is looked at
// again to say so.
import type { engine } from "@mythra/core";
import { type PtyLoader, stripAnsi, type TerminalEvent, TerminalManager } from "@mythra/exec";
import type { OutputId, ProviderId, SignInRun, TerminalId } from "@mythra/protocol";
import type { BrowserSignIn, TerminalSignIn } from "@mythra/provider-kit";
import { type Attached, EngineError, invalidState, type Tx } from "./base.ts";
import { type HostPlatform, type Launcher, urlLaunch, urlProblem } from "./host-open.ts";
import type { Outputs } from "./outputs.ts";
import { ptyReader, streamToPty } from "./pty.ts";

export interface SignInOptions {
  loadPty?: PtyLoader;
  /** Opens the page of a login without a terminal. */
  launcher: Launcher;
  platform: HostPlatform;
  /** An account was detected again: publishes the providers (compose's `providersChanged`). */
  changed?: () => Promise<void>;
  /** A sign-in went through: its plan limits are read again. */
  signedIn(provider: ProviderId, accountId: string): void;
}

type Outcome = { ok: true } | { ok: false; problem: string };

interface Run {
  provider: ProviderId;
  /** The provider's name, for the user. */
  name: string;
  info: SignInRun;
  /** The sign-in there was when it began. */
  before: string | null;
  abort: AbortController;
  /** The login ended, was cancelled or ran out of time: nothing it still says counts. */
  over: boolean;
  managerId: string | null;
  /** The last of what the terminal printed. */
  text: string;
  signIn: TerminalSignIn | null;
  /** The terminal's login is over. */
  exited: (o: Outcome) => void;
  limit?: ReturnType<typeof setTimeout>;
}

/**
 * A browser sign-in can wait forever. One nobody finishes in this long stops, so an abandoned one
 * doesn't keep the engine from idling. quirk: CLAUDE-009
 */
const SIGN_IN_LIMIT_MS = 10 * 60_000;
const TOO_LONG = "Nobody finished it in 10 minutes, so it stopped.";
const KEPT_TEXT = 16_384;

const words = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class AccountSignIns {
  readonly #a: Attached;
  readonly #outputs: Outputs;
  readonly #o: SignInOptions;
  readonly #manager: TerminalManager;
  readonly #runs = new Map<string, Run>();
  readonly #byManagerId = new Map<string, Run>();

  constructor(a: Attached, outputs: Outputs, o: SignInOptions) {
    this.#a = a;
    this.#outputs = outputs;
    this.#o = o;
    this.#manager = new TerminalManager({
      ...(o.loadPty ? { loadPty: o.loadPty } : {}),
      log: (message, err) => a.log(message, err),
    });
    this.#manager.on((e) => this.#onEvent(e));
  }

  owns(terminalId: unknown): boolean {
    return typeof terminalId === "string" && this.#runs.has(terminalId);
  }

  start(call: engine.CommandCall, tx: Tx): unknown {
    const a = call.args as { provider: ProviderId; accountId: string; cols: number; rows: number };
    const port = this.#port();
    if (!port?.supports(a.provider, a.accountId)) {
      throw new EngineError("INVALID_PARAMS", "Mythra can't sign this account in.");
    }
    const others = [...this.#runs.values()].filter((r) => r.provider === a.provider);
    if (others.some((r) => r.info.state === "checking")) {
      throw invalidState("checking", "The last sign-in is still being checked. Try again shortly.");
    }
    const { ids, providers } = this.#a.host.ports;
    const run: Run = {
      provider: a.provider,
      name: providers.info(a.provider)?.displayName ?? a.provider,
      info: {
        id: ids.next("TerminalId") as TerminalId,
        accountId: a.accountId,
        state: "starting",
        startedAt: call.at,
      },
      before: port.current(a.provider, a.accountId),
      abort: new AbortController(),
      over: false,
      managerId: null,
      text: "",
      signIn: null,
      exited: () => {},
    };
    tx.afterCommit(() => {
      // One waits at a time: its page is the one in front of the user.
      for (const r of others) {
        if (!r.over || r.info.accountId === a.accountId) this.#drop(r);
      }
      this.#runs.set(run.info.id, run);
      this.#publish(run.provider);
      void this.#go(run, a.cols, a.rows).catch((err) => this.#a.log("a sign-in broke off", err));
    });
    return { signInId: run.info.id };
  }

  cancel(call: engine.CommandCall, tx: Tx): unknown {
    const run = this.#runs.get((call.args as { signInId: string }).signInId);
    tx.afterCommit(() => {
      if (!run || run.info.state === "checking" || run.info.state === "done") return;
      const waited = !run.over;
      this.#drop(run);
      this.#publish(run.provider);
      if (waited) void this.#lookAgain(run);
    });
    return {};
  }

  stream(method: string, params: unknown): void {
    const { terminalId } = params as { terminalId: string };
    streamToPty(this.#manager, this.#runs.get(terminalId)?.managerId, method, params);
  }

  /** A sign-in waiting for the user keeps the engine from idling. */
  activeWork(): number {
    return [...this.#runs.values()].filter((r) => !r.over || r.info.state === "checking").length;
  }

  dispose(): void {
    for (const r of this.#runs.values()) {
      r.over = true;
      clearTimeout(r.limit);
      r.abort.abort();
    }
    this.#manager.dispose();
  }

  #port() {
    return this.#a.host.ports.providers.signIns;
  }

  async #go(run: Run, cols: number, rows: number): Promise<void> {
    run.limit = setTimeout(() => {
      this.#stop(run);
      this.#fail(run, TOO_LONG);
    }, SIGN_IN_LIMIT_MS);
    run.limit.unref?.();
    let outcome: Outcome;
    try {
      const port = this.#port();
      if (!port) return;
      const { signIn, cwd } = await port.prepare(run.provider, run.info.accountId);
      if (run.over) return;
      outcome =
        signIn.kind === "terminal"
          ? await this.#inTerminal(run, signIn, cwd, { cols, rows })
          : await this.#inBrowser(run, signIn);
    } catch (err) {
      outcome = { ok: false, problem: words(err) };
    }
    if (run.over || this.#a.closed) return;
    run.over = true;
    clearTimeout(run.limit);
    if (!outcome.ok) return this.#fail(run, outcome.problem);
    this.#free(run);
    this.#set(run, { state: "checking", url: undefined, needsUser: undefined });
    try {
      await this.#signedIn(run);
    } catch (err) {
      this.#end(run, { state: "failed", problem: words(err) });
    }
  }

  async #inTerminal(
    run: Run,
    signIn: TerminalSignIn,
    cwd: string,
    size: { cols: number; rows: number },
  ): Promise<Outcome> {
    const ready = await this.#manager.available();
    if (!ready.ok) return { ok: false, problem: ready.error };
    const outputId = this.#a.host.ports.ids.next("OutputId") as OutputId;
    await this.#a.write((tx, at) =>
      this.#outputs.create(tx, {
        id: outputId,
        kind: "terminal",
        sourceId: run.info.id,
        at,
        spill: false,
      }),
    );
    run.info = { ...run.info, outputId };
    run.signIn = signIn;
    const exited = new Promise<Outcome>((resolve) => {
      run.exited = resolve;
    });
    if (!run.over) {
      const shell = { file: signIn.file, args: signIn.args };
      const st = await this.#manager.open({ cwd, ...size, shell, env: signIn.env });
      run.managerId = st.id;
      this.#byManagerId.set(st.id, run);
      this.#outputs.attachReader(outputId, ptyReader(this.#manager, st.id));
    }
    if (run.over) {
      // Cancelled meanwhile.
      this.#free(run);
      return { ok: false, problem: "" };
    }
    this.#set(run, { state: "browser" });
    return exited;
  }

  #inBrowser(run: Run, signIn: BrowserSignIn): Promise<Outcome> {
    return signIn.run({
      signal: run.abort.signal,
      onUrl: (url) => {
        if (run.over) return;
        this.#set(run, { state: "browser", url });
        const opening = urlProblem(url)
          ? Promise.reject(new Error("not a web page"))
          : this.#o.launcher(urlLaunch(url, this.#o.platform));
        opening.catch(() => {
          if (!run.over) this.#set(run, { needsUser: true });
        });
      },
    });
  }

  #onEvent(e: TerminalEvent): void {
    if (e.type === "links") return;
    const run = this.#byManagerId.get(e.type === "output" ? e.terminalId : e.terminal.id);
    if (!run) return;
    if (e.type === "output") {
      this.#outputs.append(run.info.outputId as OutputId, e.offset, e.data);
      run.text = (run.text + e.data).slice(-KEPT_TEXT);
      const asks = !run.over && !run.info.needsUser && run.signIn?.needsUser?.(plain(run.text));
      if (asks) this.#set(run, { needsUser: true });
    } else if (e.terminal.status === "exited") {
      const why = run.signIn?.explain?.(plain(run.text));
      run.exited(
        e.terminal.exitCode === 0
          ? { ok: true }
          : { ok: false, problem: why ?? `${run.name}'s sign-in stopped before it finished.` },
      );
    }
  }

  /** The login says it went through: sessions move to it, and a fresh detection has the last word. */
  async #signedIn(run: Run): Promise<void> {
    const port = this.#port();
    if (!port) return;
    const { provider } = run;
    const { accountId } = run.info;
    await port.renewed(provider, accountId);
    await this.#a.host.renewSessions([provider], accountId);
    const found = await port.check(provider, accountId);
    if (!found.ready) {
      const problem =
        found.problem ?? `${run.name} finished its sign-in, but still says it's signed out.`;
      this.#end(run, { state: "failed", problem });
    } else {
      this.#end(run, { state: "done", ...(found.who ? { who: found.who } : {}) });
    }
    await this.#o.changed?.();
    if (found.ready) this.#o.signedIn(provider, accountId);
  }

  #fail(run: Run, problem: string): void {
    this.#end(run, { state: "failed", problem });
    void this.#lookAgain(run);
  }

  /** Nothing was signed in: says what the account is on now, which should be what it was. */
  async #lookAgain(run: Run): Promise<void> {
    const port = this.#port();
    if (!port || this.#a.closed) return;
    try {
      await port.renewed(run.provider, run.info.accountId);
      const { fingerprint } = await port.check(run.provider, run.info.accountId);
      // It went through at the very moment it was cancelled.
      if (fingerprint && fingerprint !== run.before) {
        await this.#a.host.renewSessions([run.provider], run.info.accountId);
      }
      this.#publish(run.provider);
      await this.#o.changed?.();
    } catch (err) {
      this.#a.log("looking at an account after its sign-in ended failed", err);
    }
  }

  /** Ends the login, whatever it was doing. */
  #stop(run: Run): void {
    run.over = true;
    clearTimeout(run.limit);
    run.abort.abort();
    this.#free(run);
  }

  #drop(run: Run): void {
    this.#stop(run);
    this.#runs.delete(run.info.id);
  }

  /** Lets go of its terminal and what that printed. */
  #free(run: Run): void {
    const { outputId, ...info } = run.info;
    run.info = info;
    if (run.managerId) {
      this.#byManagerId.delete(run.managerId);
      this.#manager.close(run.managerId);
      run.managerId = null;
    }
    if (!outputId) return;
    this.#a
      .write((tx) => this.#outputs.end(tx, outputId))
      .then(() => this.#outputs.forget(outputId))
      .catch((err) => this.#a.log("ending a sign-in's output failed", err));
  }

  #end(run: Run, change: Pick<SignInRun, "state" | "problem" | "who">): void {
    const endedAt = this.#a.now();
    this.#set(run, { ...change, endedAt, url: undefined, needsUser: undefined });
  }

  #set(run: Run, change: { [K in keyof SignInRun]?: SignInRun[K] | undefined }): void {
    const next = Object.entries({ ...run.info, ...change }).filter(([, v]) => v !== undefined);
    run.info = Object.fromEntries(next) as unknown as SignInRun;
    if (this.#runs.has(run.info.id)) this.#publish(run.provider);
  }

  /** The provider as clients see it, with its runs as they are now. */
  #publish(provider: ProviderId): void {
    if (this.#a.closed) return;
    const { providers } = this.#a.host.ports;
    const mine = [...this.#runs.values()].filter((r) => r.provider === provider);
    providers.signIns?.show(
      provider,
      mine.map((r) => r.info),
    );
    this.#a
      .write((tx) => {
        const value = providers.info(provider);
        if (!value) return;
        tx.change({ op: "upsert", ref: { type: "provider", id: provider }, value }, ["providers"]);
      })
      .catch((err) => this.#a.log("publishing a sign-in failed", err));
  }
}

const plain = (raw: string) => stripAnsi(raw).visible;

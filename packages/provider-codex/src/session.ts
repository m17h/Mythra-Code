// A live Codex thread on a (possibly shared) app-server runtime. One parser, one turn queue, one
// request tracker; the account is checked before every billed request.
import type { AuthSource } from "@mythra/protocol";
import {
  AsyncQueue,
  type ExitInfo,
  type FrameRecorder,
  messageText,
  type NormalizedEvent,
  type OpenOptions,
  type ProviderAnswer,
  ProviderError,
  type ProviderSession,
  RequestTracker,
  type SessionEvent,
  SessionGrants,
  type SessionInit,
  type SteerResult,
  type TurnSend,
} from "@mythra/provider-kit";
import { accountFromRead, billingRefusal, type CodexBilling, type CodexMode } from "./account.ts";
import { responseFor } from "./approvals.ts";
import { redactFrame, turnParams, userInput } from "./config.ts";
import { isDeliveryUnknown, RpcReplyError } from "./connection.ts";
import { configStamp } from "./home.ts";
import { turnUnsent } from "./items.ts";
import type { CodexParsed } from "./parser.ts";
import { CodexParser } from "./parser.ts";
import { type CodexRoute, routeChanged } from "./route.ts";
import type { CodexRuntime, RuntimeSink } from "./runtime.ts";
import type { Lease } from "./supervisor.ts";
import { hasTerminals, terminateTurnCommands } from "./terminals.ts";
import { malformedString } from "./wire.ts";

export interface SessionDeps {
  lease: Lease;
  options: OpenOptions;
  mode: CodexMode;
  billing: CodexBilling;
  /** Empty until `thread/start` replies (then `bind`). */
  threadId: string;
  /** The account the session opened with; a different one later refuses billed requests. */
  accountFingerprint: string;
  /** The user's home folder, which no writable root may be or hold. quirk: CODEX-032 */
  homeDir: string;
  /** A routed model provider (OpenRouter): its payer is checked instead of the Codex account. */
  route?: CodexRoute;
  /** How long a turn Codex says failed may take to complete before the session ends it. */
  failGraceMs: number;
}

const FOR_SESSION = { kind: "approval", optionId: "acceptForSession" } as const;

interface Turn {
  queue: AsyncQueue<NormalizedEvent>;
  stop: "none" | "latched" | "sent";
  /** `turn/start` was written: from then on Codex ends the turn, or its process does. */
  written: boolean;
  /** Codex item ids of the commands this turn started. quirk: CODEX-051 */
  commands: Set<string>;
  /** The user's config.toml before the turn (shared mode). quirk: CODEX-048 */
  configStamp: string | null;
  /** Ends a turn Codex said had failed and never completed. quirk: CODEX-015 */
  failing?: NodeJS.Timeout;
}

export class CodexSession implements ProviderSession, RuntimeSink {
  init!: SessionInit;
  readonly parser: CodexParser;
  readonly #d: SessionDeps;
  readonly #rt: CodexRuntime;
  readonly #tracker = new RequestTracker();
  readonly #recorder: FrameRecorder | null;
  /** What the user allowed for this session. quirk: CODEX-072, CODEX-083 */
  readonly #grants: SessionGrants;
  #turn: Turn | null = null;
  #closed = false;
  #steerSeq = 0;
  #threadId: string;

  constructor(d: SessionDeps) {
    this.#d = d;
    this.#rt = d.lease.runtime;
    this.#recorder = d.options.recorder ?? null;
    this.#threadId = d.threadId;
    this.#grants = new SessionGrants(d.options.sessionGrants);
    this.parser = new CodexParser({
      threadId: d.threadId || null,
      generation: this.#rt.generation,
    });
  }

  /** Sets the thread id once `thread/start` returned it. */
  bind(threadId: string): void {
    this.#threadId = threadId;
    this.parser.threadId ??= threadId;
  }

  // ── RuntimeSink ────────────────────────────────────────────────────────────────────────────

  onFrame(dir: "in" | "out", data: unknown): void {
    this.#recorder?.record(dir, redactFrame(data));
    this.#deliver(this.parser.parse({ t: 0, dir, data }));
  }

  onStderr(text: string): void {
    this.#recorder?.record("err", text);
    this.parser.parse({ t: 0, dir: "err", data: text });
  }

  onExit(info: ExitInfo, stderrTail: string): void {
    this.#deliver({ turn: this.parser.end(), outside: [] });
    this.#closed = true;
    this.#emit({ type: "exited", code: info.code, signal: info.signal, stderrTail });
    this.#d.lease.release();
    void this.#recorder?.close();
  }

  onAccount(auth: AuthSource | null): void {
    if (this.#d.route) return; // the Codex account doesn't pay for a routed thread
    if (auth) this.#emit({ type: "accountChanged", auth });
    else this.#emit({ type: "diagnostic", message: "Codex reports it is signed out." });
  }

  // ── ProviderSession ────────────────────────────────────────────────────────────────────────

  send(input: TurnSend): AsyncIterable<NormalizedEvent> {
    if (this.#closed || !this.#rt.alive) throw new ProviderError("closed", "the session is closed");
    if (this.#turn) throw new ProviderError("busy", "a turn is already running; nothing was sent");
    if (malformedString(messageText(input)) !== null) {
      throw new ProviderError("protocol", "the message has malformed text; nothing was sent");
    }
    this.#refuseImages(input);
    const params = turnParams(
      this.#threadId,
      input,
      this.#d.options,
      input.effort,
      this.#d.homeDir,
    );
    const turn: Turn = {
      queue: new AsyncQueue<NormalizedEvent>(),
      stop: "none",
      written: false,
      commands: new Set(),
      configStamp: this.#d.mode === "shared" ? configStamp(this.#rt.codexHome) : null,
    };
    this.#turn = turn;
    void this.#start(turn, params);
    return turn.queue;
  }

  async steer(input: TurnSend): Promise<SteerResult> {
    const turnId = this.parser.turnId;
    if (!this.#turn || this.#closed) return { accepted: false, reason: "notRunning" };
    if (!turnId) return { accepted: false, reason: "notRunning" };
    this.#refuseImages(input);
    await this.#checkAccount();
    const steerId = `steer-${++this.#steerSeq}`;
    try {
      // `turn/steer` carries no settings: a model or effort change needs a new turn.
      // quirk: CODEX-021
      await this.#rt.request(
        "turn/steer",
        {
          threadId: this.#threadId,
          clientUserMessageId: steerId,
          input: userInput(input),
          expectedTurnId: turnId,
        },
        this,
      );
    } catch (err) {
      if (err instanceof RpcReplyError) {
        const mismatch = /expected|turn id|mismatch|not steerable/i.test(err.rpc.message);
        return { accepted: false, reason: mismatch ? "turnMismatch" : "notRunning" };
      }
      throw err;
    }
    // The reply is Codex taking it, also when the turn ended in the same moment.
    return { accepted: true, steerId };
  }

  async interrupt(): Promise<void> {
    const turn = this.#turn;
    if (!turn || this.#closed || turn.stop === "sent") return;
    // Stop is latched until the turn id is known. quirk: CODEX-022
    turn.stop = "latched";
    await this.#sendInterrupt(turn);
  }

  async respond(requestId: string, answer: ProviderAnswer): Promise<void> {
    if (this.#closed) throw new ProviderError("closed", "the session is closed");
    const pending = this.parser.requests.get(requestId);
    if (!pending) {
      this.#tracker.claim(requestId, answer);
      throw new ProviderError("unknownRequest", `no open request ${requestId}`);
    }
    const result = responseFor(pending, answer);
    this.#tracker.claim(requestId, answer);
    if (answer.kind === "approval" && answer.optionId === FOR_SESSION.optionId) {
      this.#grants.allow(pending.grants ?? []);
    }
    await this.#rt.rpc.respond(pending.rawId, result, this);
  }

  get sessionGrants(): readonly string[] {
    return this.#grants.list;
  }

  async backgroundWork(): Promise<boolean> {
    return !this.#closed && (await hasTerminals(this.#rt, this.#threadId, this));
  }

  async close(): Promise<void> {
    if (this.#closed) {
      await this.#recorder?.close(); // the app-server may have exited first; wait for the flush
      return;
    }
    this.#closed = true;
    const turn = this.#turn;
    const turnId = this.parser.turnId;
    if (turn && turnId) {
      void this.#rt
        .request("turn/interrupt", { threadId: this.#threadId, turnId }, this)
        .catch(() => {});
    }
    this.#deliver({ turn: this.parser.abandon("sessionClosed", "closed"), outside: [] });
    if (turn && !turn.written) this.#endUnsent(turn, null);
    this.#rt.detach(this.#threadId);
    if (this.#rt.alive) {
      void this.#rt.request("thread/unsubscribe", { threadId: this.#threadId }).catch(() => {});
    }
    this.#d.lease.release();
    await this.#recorder?.close();
  }

  // ── Internals ──────────────────────────────────────────────────────────────────────────────

  /** A model that takes no image input gets none: refused before anything is written. */
  #refuseImages(input: TurnSend): void {
    if (input.images?.length && !this.init.capabilities.images) {
      // quirk: CODEX-053
      throw new ProviderError(
        "unsupported",
        `${this.init.model} doesn't take images; nothing was sent`,
      );
    }
  }

  async #start(turn: Turn, params: Record<string, unknown>): Promise<void> {
    try {
      await this.#checkAccount();
    } catch (err) {
      return this.#endUnsent(turn, err);
    }
    if (this.#turn !== turn) return; // closed meanwhile: nothing may be written any more
    if (turn.stop !== "none") {
      // Stopped before anything was written: the input never reached Codex.
      return this.#endUnsent(turn, null);
    }
    try {
      // Registered before the write, so a completion that beats the reply still lands.
      // quirk: CODEX-002
      turn.written = true;
      await this.#rt.request("turn/start", params, this);
    } catch (err) {
      if (err instanceof RpcReplyError) return; // the parser ended the turn from the reply
      if (isDeliveryUnknown(err)) {
        // Process death ends the turn through onExit; a lost reply on a live process doesn't.
        if (this.#rt.alive && this.#turn === turn) {
          this.#deliver({ turn: this.parser.abandon("processExited", err.message), outside: [] });
        }
        return;
      }
      return this.#endUnsent(turn, err);
    }
    // The stop may have been latched while the reply was in flight.
    if ((turn.stop as Turn["stop"]) === "latched") await this.#sendInterrupt(turn);
  }

  /**
   * Checks the account before a billed request: shared mode bills only the ChatGPT subscription,
   * and a different account than the session opened with is refused. quirk: CODEX-003
   */
  async #checkAccount(): Promise<void> {
    if (this.#d.route) {
      const auth = await this.#d.route.auth();
      if (auth.fingerprint !== this.#d.accountFingerprint) throw routeChanged(auth);
      return;
    }
    const account = accountFromRead(
      await this.#rt.request("account/read", { refreshToken: false }),
    );
    const refusal = billingRefusal(this.#d.mode, this.#d.billing, account);
    if (refusal) throw refusal;
    if (account.auth && account.auth.fingerprint !== this.#d.accountFingerprint) {
      this.#emit({ type: "accountChanged", auth: account.auth });
      throw new ProviderError(
        "billingAmbiguous",
        "The Codex account changed since this session opened.",
      );
    }
  }

  async #sendInterrupt(turn: Turn): Promise<void> {
    const turnId = this.parser.turnId;
    if (!turnId || turn.stop === "sent" || this.#turn !== turn) return;
    turn.stop = "sent";
    // Answered before the turn ends; the turn stays `stopping` until `turn/completed`.
    // quirk: CODEX-022
    await this.#rt
      .request("turn/interrupt", { threadId: this.#threadId, turnId }, this)
      .catch(() => {});
  }

  /** The end of a stopped turn waits until its leftover commands are gone. quirk: CODEX-051 */
  async #endAfterCleanup(turn: Turn, end: NormalizedEvent): Promise<void> {
    const left = await terminateTurnCommands(this.#rt, this.#threadId, turn.commands, this);
    if (left !== null) {
      const message = `Codex may still be running a command this turn started (${left}).`;
      turn.queue.push({ type: "diagnostic", level: "warn", message });
    }
    if (this.#turn !== turn) return;
    turn.queue.push(end);
    this.#settleTurn();
  }

  #endUnsent(turn: Turn, err: unknown): void {
    if (this.#turn !== turn) return;
    turn.queue.push(turnUnsent(err));
    this.#settleTurn();
  }

  #deliver(p: CodexParsed): void {
    if (p.refuse) {
      // quirk: CODEX-008
      const { rawId, method } = p.refuse;
      void this.#rt.rpc
        .respondError(rawId, `Mythra doesn't support "${method}"; refused.`, this)
        .catch(() => {});
    }
    if (p.failing && this.#turn) {
      const fail = () => this.#deliver({ turn: this.parser.fail(), outside: [] });
      this.#turn.failing ??= setTimeout(fail, this.#d.failGraceMs);
    }
    for (const e of p.turn) {
      if (e.type === "request.opened" && (this.#answered(e.requestId) || !this.#track(e))) continue;
      if (e.type === "tool.started" && e.command) this.#turn?.commands.add(e.itemId);
      const turn = this.#turn;
      if (e.type === "turn.ended" && turn?.stop === "sent" && turn.commands.size > 0) {
        void this.#endAfterCleanup(turn, e);
        continue;
      }
      if (e.type === "request.withdrawn") this.#tracker.withdraw(e.requestId);
      this.#turn?.queue.push(e);
      if (e.type === "turn.started" && this.#turn?.stop === "latched")
        void this.#sendInterrupt(this.#turn);
      if (e.type === "turn.ended") this.#settleTurn();
    }
    for (const e of p.outside) this.#emit({ type: "unsolicited", event: e });
  }

  #settleTurn(): void {
    clearTimeout(this.#turn?.failing);
    const stamp = this.#turn?.configStamp;
    if (stamp && stamp !== "unknown" && configStamp(this.#rt.codexHome) !== stamp) {
      this.#emit({
        type: "diagnostic",
        message:
          "Codex changed config.toml in your Codex home during this turn (it records project trust " +
          "there when a turn runs commands). Mythra didn't write it.",
      });
    }
    this.#tracker.settleAll();
    this.parser.requests.clear();
    this.#turn?.queue.close();
    this.#turn = null;
  }

  /**
   * Codex asks about something the user allowed for this session, and doesn't know it (any more): it
   * gets the same answer. quirk: CODEX-072, CODEX-083
   */
  #answered(requestId: string): boolean {
    const pending = this.parser.requests.get(requestId);
    if (!pending?.decisions.has(FOR_SESSION.optionId) || this.#turn?.stop !== "none") return false;
    if (!this.#grants.covers(pending.grants, pending.forgets)) return false;
    this.#grants.allow(pending.grants ?? []);
    const answer = responseFor(pending, FOR_SESSION);
    void this.#rt.rpc.respond(pending.rawId, answer, this).catch(() => {});
    return true;
  }

  #track(e: Extract<NormalizedEvent, { type: "request.opened" }>): boolean {
    try {
      this.#tracker.open(e);
      return true;
    } catch (err) {
      this.#turn?.queue.push({ type: "diagnostic", level: "warn", message: String(err) });
      return false;
    }
  }

  #emit(e: SessionEvent): void {
    try {
      this.#d.options.onSessionEvent?.(e);
    } catch {
      // A throwing listener must not break the pump.
    }
  }
}

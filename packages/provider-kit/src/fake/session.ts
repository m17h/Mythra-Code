// A live session with the fake child process. Shows the shape every real session follows: one
// stdout pump, one parser, a per-turn queue, a request tracker, and a close that ends the tree.
import {
  type OpenOptions,
  ProviderError,
  type ProviderSession,
  type SessionEvent,
  type SessionInit,
  type SteerResult,
  type TurnSend,
} from "../adapter.ts";
import type { EventOf, NormalizedEvent, ProviderAnswer } from "../events.ts";
import { SessionGrants } from "../grants.ts";
import type { ProviderProcess } from "../process/spawn.ts";
import { AsyncQueue } from "../queue.ts";
import { type FrameRecorder, frameData } from "../recorder.ts";
import { failClosedAnswer, RequestTracker } from "../requests.ts";
import type { ControlFrame, FakeParser, ParsedFrame } from "./parser.ts";

const STEER_ACK_TIMEOUT_MS = 10_000;

export interface FakeSessionOptions {
  proc: ProviderProcess;
  parser: FakeParser;
  recorder: FrameRecorder | null;
  onSessionEvent: OpenOptions["onSessionEvent"];
  closeGraceMs: number;
  steerSupported: boolean;
  backgroundWork: boolean;
  sessionGrants?: readonly string[] | undefined;
}

export class FakeSession implements ProviderSession {
  init!: SessionInit;
  readonly #o: FakeSessionOptions;
  readonly #tracker = new RequestTracker();
  readonly #steers = new Map<string, (r: SteerResult) => void>();
  readonly #grants: SessionGrants;
  /** Open approvals: what allowing one for the session covers (its title), and that option. */
  readonly #asked = new Map<string, { key: string; optionId: string }>();
  #turn: AsyncQueue<NormalizedEvent> | null = null;
  #closed = false;
  #steerSeq = 0;
  #onControl: ((c: ControlFrame) => void) | null = null;

  constructor(o: FakeSessionOptions) {
    this.#o = o;
    this.#grants = new SessionGrants(o.sessionGrants);
  }

  get sessionGrants(): readonly string[] {
    return this.#grants.list;
  }

  /** Feeds one raw stdout line; the pump calls this. */
  onLine(line: string): void {
    const data = frameData(line);
    this.#o.recorder?.record("out", data);
    const parsed = this.#o.parser.parse({ t: 0, dir: "out", data });
    if (parsed.control) {
      if (parsed.control.k === "steerRejected") {
        this.#steers.get(parsed.control.steerId)?.({ accepted: false, reason: "notRunning" });
      }
      this.#onControl?.(parsed.control);
    }
    if (parsed.denyRequest) {
      const { requestId, method } = parsed.denyRequest;
      // Unknown request kinds are denied, never left hanging or approved. quirk: CODEX-008
      void this.#write({ op: "respond", requestId, answer: failClosedAnswer(method) }).catch(
        () => {},
      );
    }
    this.#deliver(parsed);
  }

  onStderr(text: string): void {
    this.#o.recorder?.record("err", text);
    this.#o.parser.parse({ t: 0, dir: "err", data: text });
  }

  /** The process is gone (and stdout drained). */
  onExit(code: number | null, signal: string | null): void {
    this.#deliver({
      turn: this.#o.parser.guard.abandon("processExited", this.#o.parser.crashMessage()),
      outside: [],
    });
    this.#emit({ type: "exited", code, signal, stderrTail: this.#o.proc.stderrTail() });
    this.#closed = true;
    void this.#o.recorder?.close();
  }

  /** Waits for the child's first control frame (ready / openFailed / resumeFailed). */
  waitControl(): Promise<ControlFrame> {
    return new Promise((resolve) => {
      this.#onControl = (c) => {
        if (c.k === "steerRejected") return;
        this.#onControl = null;
        resolve(c);
      };
    });
  }

  /** The first write: the script and resume id. */
  writeInit(op: Record<string, unknown>): Promise<void> {
    return this.#write(op);
  }

  send(input: TurnSend): AsyncIterable<NormalizedEvent> {
    if (this.#closed || this.#o.proc.hasExited())
      throw new ProviderError("closed", "the session is closed");
    if (this.#turn) throw new ProviderError("busy", "a turn is already running; nothing was sent");
    const q = new AsyncQueue<NormalizedEvent>();
    this.#turn = q;
    this.#write({ op: "send", input }).catch((err: unknown) => {
      const why =
        err instanceof ProviderError && err.code === "writeTimeout"
          ? "delivery unknown"
          : "process gone";
      this.#deliver({
        turn: this.#o.parser.guard.abandon("processExited", `could not write the turn (${why})`),
        outside: [],
      });
    });
    return q;
  }

  /** Capabilities are the source of truth; an unsupported steer says so rather than queuing. */
  steer(input: TurnSend): Promise<SteerResult> {
    if (!this.#o.steerSupported) return Promise.resolve({ accepted: false, reason: "unsupported" });
    if (!this.#turn || this.#closed)
      return Promise.resolve({ accepted: false, reason: "notRunning" });
    const steerId = `steer-${++this.#steerSeq}`;
    return new Promise<SteerResult>((resolve) => {
      const timer = setTimeout(
        () => settle({ accepted: false, reason: "notRunning" }),
        STEER_ACK_TIMEOUT_MS,
      );
      const settle = (r: SteerResult) => {
        clearTimeout(timer);
        this.#steers.delete(steerId);
        resolve(r);
      };
      this.#steers.set(steerId, settle);
      this.#write({ op: "steer", steerId, input }).catch(() =>
        settle({ accepted: false, reason: "notRunning" }),
      );
    });
  }

  async interrupt(): Promise<void> {
    if (!this.#turn || this.#closed) return;
    await this.#write({ op: "interrupt" }).catch(() => {});
  }

  async respond(requestId: string, answer: ProviderAnswer): Promise<void> {
    if (this.#closed) throw new ProviderError("closed", "the session is closed");
    this.#tracker.claim(requestId, answer);
    const asked = this.#asked.get(requestId);
    if (asked && answer.kind === "approval" && answer.optionId === asked.optionId) {
      this.#grants.allow([asked.key]);
    }
    await this.#write({ op: "respond", requestId, answer });
  }

  async backgroundWork(): Promise<boolean> {
    return this.#o.backgroundWork;
  }

  async close(): Promise<void> {
    if (this.#closed) {
      // The process may have exited first; still wait for the recording to reach disk.
      await this.#o.recorder?.close();
      return;
    }
    this.#closed = true;
    this.#deliver({ turn: this.#o.parser.guard.abandon("sessionClosed", "closed"), outside: [] });
    const { proc } = this.#o;
    proc.endInput();
    const timeout = (ms: number) =>
      new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms).unref());
    if ((await Promise.race([proc.exited, timeout(this.#o.closeGraceMs)])) === "timeout") {
      proc.kill();
      await Promise.race([proc.exited, timeout(5_000)]);
    }
    await this.#o.recorder?.close();
  }

  #write(op: Record<string, unknown>): Promise<void> {
    this.#o.recorder?.record("in", op);
    this.#o.parser.parse({ t: 0, dir: "in", data: op });
    return this.#o.proc.write(`${JSON.stringify(op)}\n`);
  }

  #deliver(p: Pick<ParsedFrame, "turn" | "outside">): void {
    for (const e of p.turn) {
      if (e.type === "request.opened" && (this.#answered(e) || !this.#track(e))) continue;
      if (e.type === "request.withdrawn") this.#tracker.withdraw(e.requestId);
      else if (e.type === "steer.accepted")
        this.#steers.get(e.steerId)?.({ accepted: true, steerId: e.steerId });
      this.#turn?.push(e);
      if (e.type === "turn.ended") {
        this.#tracker.settleAll();
        for (const settle of [...this.#steers.values()])
          settle({ accepted: false, reason: "notRunning" });
        this.#turn?.close();
        this.#turn = null;
      }
    }
    for (const e of p.outside) this.#emit({ type: "unsolicited", event: e });
  }

  /** Allowed for the session before it was resumed: the same answer again. */
  #answered(e: EventOf<"request.opened">): boolean {
    const optionId = e.options.find((o) => o.kind === "allowSession")?.id;
    if (e.prompt.kind !== "approval" || !optionId) return false;
    const key = e.prompt.title;
    this.#asked.set(e.requestId, { key, optionId });
    if (!this.#grants.covers([key])) return false;
    this.#grants.allow([key]);
    const answer = { kind: "approval", optionId };
    void this.#write({ op: "respond", requestId: e.requestId, answer }).catch(() => {});
    return true;
  }

  /** Records a request; a duplicate id is surfaced, never allowed to break the pump. */
  #track(e: EventOf<"request.opened">): boolean {
    try {
      this.#tracker.open(e);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.#turn?.push({ type: "diagnostic", level: "warn", message });
      return false;
    }
  }

  #emit(e: SessionEvent): void {
    try {
      this.#o.onSessionEvent?.(e);
    } catch {
      // A throwing listener must not break the pump.
    }
  }
}

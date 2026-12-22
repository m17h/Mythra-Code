// The reviewer of a second opinion (lifecycle.md §9.6, I-O2): one session of its provider and one
// message, never sent again. Nobody is there to ask, so whatever it asks for is denied at once.
import type { engine } from "@mythra/core";
import type { ReviewRun } from "@mythra/protocol";
import {
  denyAnswer,
  type EventOf,
  isProviderError,
  type NormalizedEvent,
  type ProviderAnswer,
  type ProviderSession,
  type TokenUsage,
} from "@mythra/provider-kit";

export class Reviewer {
  /** What it wrote, message by message; read when the review ends, however it ends. */
  readonly #said = new Map<string, string>();
  readonly #edits = new Set<string>();
  readonly #used: (tokens: TokenUsage) => void;
  #session: ProviderSession | null = null;
  #closing: Promise<void> | null = null;
  /** The message went out, so the provider may have billed it. */
  sent = false;
  /** Things it asked to do and was refused. */
  refused = 0;
  tokens: TokenUsage | null = null;

  /** `used` hears what the review has used so far, each time its provider says so. */
  constructor(used: (tokens: TokenUsage) => void = () => {}) {
    this.#used = used;
  }

  get messages(): string[] {
    return [...this.#said.values()];
  }

  /**
   * Sends `text` to the session `open` opens, and reads until the turn ends. Null when it answered,
   * else why it didn't, for the user. The session is closed when this settles.
   */
  async ask(
    run: Pick<ReviewRun, "billing">,
    open: () => Promise<engine.OpenedSession>,
    text: string,
  ): Promise<string | null> {
    const stopped = "The review was stopped before anything was sent.";
    if (this.#closing) return stopped;
    const { session } = await open();
    this.#session = session;
    try {
      if (this.#closing) return stopped;
      if (session.init.auth.billing !== run.billing) {
        return "It would have been billed differently from what you were shown, so nothing was sent.";
      }
      this.sent = true;
      let end: EventOf<"turn.ended"> | null = null;
      for await (const e of session.send({ text, origin: "engine" })) {
        if (e.type === "turn.ended") end = e;
        else if (await this.#take(session, e)) {
          return "The reviewer edited a file, which it may not do, so it was stopped.";
        }
      }
      if (end?.status === "failed") return end.error?.message ?? "The reviewer failed.";
      if (end?.status !== "completed") return "The reviewer stopped before it was done.";
      const wrote = this.messages.some((m) => m.trim() !== "");
      return wrote ? null : "The reviewer ended without writing anything.";
    } finally {
      await this.close();
    }
  }

  /** Ends the session and its processes. Before there is one, nothing will be sent to it. */
  close(): Promise<void> {
    this.#closing ??= Promise.resolve();
    const session = this.#session;
    if (session) {
      this.#session = null;
      this.#closing = session.close();
    }
    return this.#closing;
  }

  /** True when a file was edited after all: the read-only mode didn't hold. */
  async #take(session: ProviderSession, e: NormalizedEvent): Promise<boolean> {
    switch (e.type) {
      case "text.delta":
        if (e.channel === "assistant") {
          this.#said.set(e.itemId, (this.#said.get(e.itemId) ?? "") + e.delta);
        }
        return false;
      case "text.completed":
        if (e.channel === "assistant") this.#said.set(e.itemId, e.text);
        return false;
      case "usage":
        this.tokens = e.usage;
        this.#used(e.usage);
        return false;
      case "request.unsupported":
        this.refused++; // its adapter denied it
        return false;
      case "request.opened":
        if (e.prompt.kind === "approval") this.refused++;
        await session.respond(e.requestId, noAnswer(e)).catch((err: unknown) => {
          // The provider took it back meanwhile. Any other failure ends the review.
          if (!isProviderError(err, "unknownRequest")) throw err;
        });
        return false;
      case "tool.started":
        if (e.tool === "edit") this.#edits.add(e.itemId);
        return false;
      case "tool.completed":
        return e.status === "done" && this.#edits.has(e.itemId);
      default:
        return false;
    }
  }
}

/** An approval is denied; a question is told that nobody will answer. */
function noAnswer(e: EventOf<"request.opened">): ProviderAnswer {
  if (e.prompt.kind !== "question") return denyAnswer(e.options);
  const text = "Nobody can answer during a review. Go on with what you have.";
  return {
    kind: "question",
    answers: e.prompt.questions.map((q) => ({ questionId: q.id, optionIds: [], text })),
  };
}

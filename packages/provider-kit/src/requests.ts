// Per-session bookkeeping of provider requests (approvals, questions), shared by every adapter.
// A request can be answered once; an id the session didn't issue is refused; a kind the adapter
// doesn't understand is denied (fail closed, lifecycle R2 and I-R4). One tracker per session, so
// per provider process: an answer can never reach a restarted process that reused the id, and a
// withdrawn request can't be answered.
// quirk: CODEX-009, CODEX-010
import { ProviderError } from "./errors.ts";
import type { EventOf, ProviderAnswer } from "./events.ts";

type OpenRequest = { kind: "approval" | "question"; state: "open" | "answered" };

export class RequestTracker {
  readonly #requests = new Map<string, OpenRequest>();

  /** Records a request the provider raised. A reused id replaces a settled one (CODEX-009). */
  open(event: EventOf<"request.opened">): void {
    const prev = this.#requests.get(event.requestId);
    if (prev?.state === "open") {
      throw new ProviderError("protocol", `request ${event.requestId} opened twice`);
    }
    this.#requests.set(event.requestId, {
      kind: event.prompt.kind as OpenRequest["kind"],
      state: "open",
    });
  }

  /**
   * Claims a request for answering. Throws `unknownRequest` for ids this session never issued or
   * that were withdrawn, `alreadyAnswered` for a second answer, and `protocol` for an answer of
   * the wrong kind. Call before writing the answer to the provider.
   */
  claim(requestId: string, answer: ProviderAnswer): void {
    const req = this.#requests.get(requestId);
    if (!req) throw new ProviderError("unknownRequest", `no open request ${requestId}`);
    if (req.state === "answered") {
      throw new ProviderError("alreadyAnswered", `request ${requestId} was already answered`);
    }
    if (answer.kind !== req.kind) {
      throw new ProviderError(
        "protocol",
        `request ${requestId} is a ${req.kind}, not ${answer.kind}`,
      );
    }
    req.state = "answered";
  }

  /** The provider withdrew or resolved it; later answers are refused (CODEX-010). */
  withdraw(requestId: string): boolean {
    return this.#requests.delete(requestId);
  }

  isOpen(requestId: string): boolean {
    return this.#requests.get(requestId)?.state === "open";
  }

  /** Ids still open; the turn's end expires them all (lifecycle §2.1 step 2). */
  settleAll(): string[] {
    const open = [...this.#requests].filter(([, r]) => r.state === "open").map(([id]) => id);
    this.#requests.clear();
    return open;
  }
}

/**
 * The answer for a request the adapter can't classify: deny, with a reason the provider can show.
 * quirk: CODEX-008
 */
export function failClosedAnswer(method: string): { decision: "deny"; reason: string } {
  return { decision: "deny", reason: `Mythra doesn't support "${method}" requests; denied.` };
}

/** A deny answer for an approval, picking the provider's own deny option when it offers one. */
export function denyAnswer(options: EventOf<"request.opened">["options"]): ProviderAnswer {
  const deny = options.find((o) => o.kind === "deny");
  return { kind: "approval", optionId: deny?.id ?? "deny" };
}

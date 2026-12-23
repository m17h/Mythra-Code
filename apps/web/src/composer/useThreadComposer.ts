// What the composer of an existing thread shows and does. State comes only from what the engine
// reports (the thread, its active turn, its queue, its requests, the provider); the UI never decides
// on its own that a turn started, stopped or finished.
import { type EntityOf, selectConnection, selectRequests } from "@mythra/client";
import {
  type BindingInput,
  type BlobRef,
  conversationProvider,
  type FeedbackPassage,
  type ThreadId,
} from "@mythra/protocol";
import { useMemo, useRef, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useDraft } from "../data/draft.ts";
import { useClient, useProviders, useSelector, useThread } from "../data/hooks.ts";
import { allowOnceAnswer } from "../data/requests.ts";
import { samePassage } from "../feedback/passage.ts";
import { SEEN_MS } from "../requestKeys.ts";
import { isLevel, modeAtMost } from "./binding.ts";
import { modelName } from "./lastShown.ts";
import { describe, Gate, isEmpty, type Sent, sameDraft, sendMessage, toInput } from "./submit.ts";
import { useModels } from "./useModels.ts";

type QueueEntry = EntityOf<"queueEntry">;
const EMPTY = { text: "", attachments: [], feedback: [] };
const ACTIVE = new Set(["queued", "starting", "running", "stopping"]);

export function useThreadComposer(threadId: ThreadId) {
  const client = useClient();
  const { thread, status } = useThread(threadId);
  const connection = useSelector(selectConnection);
  const draft = useDraft(threadId);
  const { providers } = useProviders();
  const provider = thread ? providers.get(thread.binding.provider) : undefined;
  const parentId = thread?.lineage.kind === "child" ? thread.lineage.parentThreadId : undefined;
  const parent = useSelector((s) => (parentId ? s.entities.thread.get(parentId) : undefined));
  const choices = useMemo(
    () => [...providers.values()].filter((p) => p.id !== "unknown"),
    [providers],
  );
  const models = useModels(choices.map((p) => String(p.id)));
  const turn = useSelector((s) =>
    thread?.activeTurnId ? s.entities.turn.get(thread.activeTurnId) : undefined,
  );
  const entries = useSelector((s) => s.entities.queueEntry);
  const requests = useSelector((s) => selectRequests(s, threadId));
  // When the request Ctrl+Enter would allow came in front: it waits a moment (requestKeys.ts), so
  // a quick second press never allows the next request unread.
  const frontId = requests.find((r) => allowOnceAnswer(r))?.id ?? null;
  const front = useRef({ id: frontId, since: performance.now() });
  if (front.current.id !== frontId) front.current = { id: frontId, since: performance.now() };
  const queue = useMemo(
    () =>
      [...entries.values()]
        .filter((q) => q.threadId === threadId && (q.state === "pending" || q.state === "held"))
        .sort((a, b) => a.position - b.position),
    [entries, threadId],
  );

  const gate = useRef(new Gate()).current;
  const [inFlight, setInFlight] = useState<Sent>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const latest = useRef(draft);
  latest.current = draft;
  // What the last successful send carried. The same draft can't go out twice: the user has to edit
  // the field first (a fast second Enter can land before the cleared field renders).
  const lastSent = useRef<Sent>(undefined);

  const live = connection.phase === "ready" && status?.phase === "live";
  // Whose agent has the conversation: the one at work, else the one it was last with.
  const conversation = turn?.binding.provider ?? (thread ? conversationProvider(thread) : null);
  const canSend = useCanCall("turn.send");
  const canStop = useCanCall("turn.stop");
  const canAnswer = useCanCall("request.answer");
  const open = thread?.state === "open";
  const running = !!turn && ACTIVE.has(String(turn.status));
  const steerable = provider?.capabilities.steer === true && turn?.status === "running";
  const busy = running || queue.length > 0 || !!thread?.hold;
  const nameOf = (t: typeof thread) =>
    (t && modelName(models, t.binding.provider, t.binding.model)) ?? "the agent";
  const agent = nameOf(thread);
  const parentAgent = parent ? nameOf(parent) : undefined;

  // The field clears in the same frame as Enter; the draft is cleared only once the engine has it.
  const shown = inFlight && sameDraft(draft, inFlight) ? EMPTY : draft;

  const blocked = !open
    ? "This thread is closed"
    : !live
      ? "Waiting for the engine"
      : !canSend
        ? "This device can't send messages"
        : undefined;

  async function submit(steerNow: boolean) {
    const { text, attachments, feedback } = draft;
    const sent = { text, attachments, feedback };
    if (blocked || isEmpty(sent) || gate.held) return;
    if (lastSent.current && sameDraft(sent, lastSent.current)) return;
    const steerTurnId = steerNow && steerable && turn ? String(turn.id) : undefined;
    await gate.run(async () => {
      setInFlight(sent);
      setError(undefined);
      setNote(
        steerNow && !steerTurnId && running
          ? turn?.status === "running"
            ? `${agent} can't take a message mid-turn, so it's queued.`
            : `${agent} hasn't started this turn yet, so it's queued.`
          : undefined,
      );
      try {
        await sendMessage(client, threadId, toInput(sent), steerTurnId);
        lastSent.current = sent;
        if (sameDraft(latest.current, sent)) latest.current.set(EMPTY);
      } catch (err) {
        setError(describe(err));
        restore(sent);
      } finally {
        setInFlight(undefined);
      }
    });
  }

  // Never lose what the user wrote: put it back, ahead of anything typed since.
  function restore(sent: Required<Sent>) {
    const now = latest.current;
    if (sameDraft(now, sent)) return;
    const text = [sent.text, now.text].filter((t) => t.trim()).join("\n\n");
    const seen = new Set(now.attachments.map((a) => a.digest));
    now.set({
      text,
      attachments: [...sent.attachments.filter((a) => !seen.has(a.digest)), ...now.attachments],
      feedback: [
        ...sent.feedback.filter((p) => !now.feedback.some((q) => samePassage(p, q))),
        ...now.feedback,
      ],
    });
  }

  /** What to add to. While a send is in flight the box shows empty, so nothing it carries is kept. */
  function base() {
    lastSent.current = undefined;
    const now = latest.current;
    const { text, attachments, feedback } = inFlight && sameDraft(now, inFlight) ? EMPTY : now;
    return { text, attachments, feedback };
  }

  const edit = (text: string) => draft.set({ ...base(), text });

  function attach(blob: BlobRef) {
    const now = base();
    if (now.attachments.some((a) => a.digest === blob.digest)) return;
    latest.current.set({ ...now, attachments: [...now.attachments, blob] });
  }

  /** Attaches a passage to give feedback on. Where it already was, or -1 when it's new. */
  function quote(passage: FeedbackPassage): number {
    const now = base();
    const at = now.feedback.findIndex((p) => samePassage(p, passage));
    if (at < 0) latest.current.set({ ...now, feedback: [...now.feedback, passage] });
    return at;
  }

  function unquote(passage: FeedbackPassage) {
    const now = base();
    const feedback = now.feedback.filter((p) => !samePassage(p, passage));
    latest.current.set({ ...now, feedback });
  }

  function detach(digest: string) {
    lastSent.current = undefined;
    const now = latest.current;
    now.set({ attachments: now.attachments.filter((a) => a.digest !== digest) });
  }

  /** Ctrl+Enter with an empty field: allow the request in front of you, once. */
  async function allowFront() {
    const request = requests.find((r) => allowOnceAnswer(r));
    const answer = request && allowOnceAnswer(request);
    if (!request || !answer || !canAnswer || !live) return false;
    if (performance.now() - front.current.since < SEEN_MS) return true;
    await gate.run(async () => {
      try {
        await client.call(
          "request.answer",
          { requestId: request.id, answer },
          { expectRev: request.rev },
        );
      } catch (err) {
        setError(describe(err));
      }
    });
    return true;
  }

  async function run(label: string, work: () => Promise<unknown>) {
    if (pending) return;
    setPending(label);
    setError(undefined);
    try {
      await work();
    } catch (err) {
      setError(describe(err));
    } finally {
      setPending(undefined);
    }
  }

  const stop = () =>
    turn && run("stop", () => client.call("turn.stop", { threadId, turnId: turn.id }));

  const removeQueued = (q: QueueEntry) =>
    run(q.id, () => client.call("queue.remove", { queueEntryId: q.id }, { expectRev: q.rev }));

  // "Send now" steers a waiting message into the running turn in one claim-once command (the
  // engine keeps it queued if the provider doesn't take it). A held one is released instead, with
  // the thread's current settings.
  const sendQueuedNow = (q: QueueEntry) =>
    run(q.id, async () => {
      if (q.state === "held") {
        await client.call(
          "queue.release",
          { queueEntryId: q.id, rebind: true },
          { expectRev: q.rev },
        );
        return;
      }
      if (!steerable || !turn) return;
      await client.call("queue.steer", { queueEntryId: q.id }, { expectRev: q.rev });
    });

  // A new provider takes the same access level in its own mode (or the nearest narrower one), since
  // the engine checks the mode against the provider it applies to.
  const setBinding = (next: Partial<BindingInput>) => {
    let binding = next;
    if (thread && next.provider && next.provider !== thread.binding.provider) {
      const level = isLevel(thread.binding.accessLevel) ? thread.binding.accessLevel : "ask";
      const mode = modeAtMost(providers.get(next.provider)?.capabilities.permissionModes, level);
      if (!mode) {
        setError("That model has no access level this thread can use.");
        return;
      }
      binding = { ...next, permissionMode: mode.id };
    }
    return run("binding", () => client.call("thread.update", { threadId, binding }));
  };

  /** Whether `next` leaves the conversation behind with its provider: the user is asked first. */
  const leaves = (next: Partial<BindingInput>) =>
    !!next.provider &&
    next.provider !== thread?.binding.provider &&
    conversation !== null &&
    next.provider !== conversation;

  // The user moves the thread's conversation to another of its provider's sign-ins (M3.38). Its
  // next turn runs there; nothing is sent now.
  const moveAccount = (accountId: string) =>
    run("binding", () =>
      client.call("thread.continueOnAccount", { threadId, accountId, continue: false }),
    );

  return {
    thread,
    provider,
    providers,
    choices,
    models,
    parent,
    parentAgent,
    agent,
    conversation,
    draft,
    shown,
    queue,
    running,
    busy,
    steerable,
    stopping: !!turn && (turn.status === "stopping" || turn.stopRequested || pending === "stop"),
    canStop: canStop && live && running,
    blocked,
    live,
    sending: !!inFlight,
    pending,
    error,
    note,
    dismiss: () => {
      setError(undefined);
      setNote(undefined);
    },
    submit,
    edit,
    attach,
    detach,
    quote,
    unquote,
    allowFront,
    stop,
    removeQueued,
    sendQueuedNow,
    setBinding,
    leaves,
    moveAccount,
  };
}

export type ThreadComposerModel = ReturnType<typeof useThreadComposer>;

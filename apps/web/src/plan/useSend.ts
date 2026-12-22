// Sending picked items (`plan.dispatch`): one command per gesture, whichever way it was made, with
// what each item said when it was picked. What the engine didn't start comes back with its reasons.
import { type EntityOf, selectConnection } from "@mythra/client";
import { useRef, useState } from "react";
import { unavailable } from "../composer/binding.ts";
import { useNewBinding } from "../composer/NewBinding.tsx";
import { Gate } from "../composer/submit.ts";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { bumpThreads } from "../frame/clock.ts";
import { message } from "../project/data.ts";
import { useStartGate } from "../usage/StartCheck.tsx";
import { useKept } from "./kept.ts";
import type { Board, Item } from "./model.ts";

export type Send = ReturnType<typeof useSend>;

export function useSend({
  project,
  board,
  picked,
  onSent,
  refresh,
}: {
  project: EntityOf<"project">;
  board: Board;
  picked: readonly Item[];
  onSent: () => void;
  /** Reads the board again. */
  refresh: () => void;
}) {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const canSend = useCanCall("plan.dispatch");
  const choice = useNewBinding(project);
  const [note, setNote] = useKept(`${project.id} ${board.path} note`, "");
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<readonly string[]>([]);
  const [error, setError] = useState<string>();
  const gate = useRef(new Gate()).current;

  const away = connection.phase !== "ready" || !choice.live;
  /** Why nothing can be sent now. */
  const why = away
    ? "Waiting for the engine"
    : !canSend
      ? "This device can't start threads"
      : (board.blocked ??
        (choice.loading ? "Loading your defaults" : unavailable(choice.provider)) ??
        (choice.binding ? undefined : "Choose a model and access first"));
  /** What the runs may cost, to agree to first (M4.6). */
  const start = useStartGate({
    provider: choice.binding ? choice.provider : undefined,
    account: choice.binding?.account,
    model: choice.model,
    models: choice.models,
    projectId: project.id,
    runs: picked.length,
  });

  async function send() {
    const { binding } = choice;
    if (why !== undefined || !binding || picked.length === 0) return;
    // Ctrl+Enter from anywhere on the page: the keyboard lands on what has to be agreed to.
    if (start.waits) return start.ask();
    await gate.run(async () => {
      setSending(true);
      setError(undefined);
      setRefused([]);
      try {
        const { result } = await client.call("plan.dispatch", {
          projectId: project.id,
          path: board.path,
          items: picked.map(({ key, digest }) => ({ key, digest })),
          binding,
          ...(note.trim() ? { note: note.trim() } : {}),
        });
        setRefused(result.refused.map((r) => r.reason));
        setNote("");
        bumpThreads();
        onSent();
      } catch (err) {
        setError(message(err));
      } finally {
        setSending(false);
        // Refused items say why they're refused only on a board that knows what the engine knows.
        refresh();
      }
    });
  }

  return {
    send: () => void send(),
    sending,
    away,
    why,
    choice,
    start,
    note,
    setNote,
    refused,
    error,
    dismiss: () => {
      setRefused([]);
      setError(undefined);
    },
  };
}

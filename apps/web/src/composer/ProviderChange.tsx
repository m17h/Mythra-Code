// Another provider's model, picked in a thread that has a conversation (product.md §2.12). No agent
// can read another provider's conversation, so the user chooses before anything changes: hand off,
// where the new agent gets a briefing of it, or start fresh and leave it behind. Nothing is sent
// either way, and closing this keeps the thread as it is.
import type { BindingInput } from "@mythra/protocol";
import { useState } from "react";
import { flushSync } from "react-dom";
import { useCanCall } from "../data/commands.ts";
import { handoffBlocked } from "../handoff/HandoffHost.tsx";
import { openHandoff } from "../handoff/open.ts";
import { useCapability } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { providerName } from "./ProviderLogo.tsx";
import type { ThreadComposerModel } from "./useThreadComposer.ts";

export function ProviderChange({
  c,
  next,
  close,
}: {
  c: ThreadComposerModel;
  /** The model that was picked; null while there's nothing to ask. */
  next: Partial<BindingInput> | null;
  close: () => void;
}) {
  const handoffOn = useCapability("handoff");
  const canHandoff = useCanCall("handoff.start");
  // What was asked last, so the words stay while the dialog leaves.
  const [asked, setAsked] = useState(next);
  if (next && next !== asked) setAsked(next);
  const { thread } = c;
  if (!thread || !asked?.provider) return null;
  const name = (id: string | null) =>
    providerName(c.providers.get(id as never) ?? { id: id as never });
  const to = name(asked.provider);
  const handsOff = handoffOn && canHandoff && !handoffBlocked(thread);

  const fresh = async () => {
    await c.setBinding(asked);
    close();
  };
  const handOff = () => {
    // Closed first, so this dialog gives focus back before the next one takes it.
    flushSync(close);
    openHandoff(thread.id, asked);
  };

  return (
    <Dialog
      open={next !== null}
      onClose={close}
      title={`Continue on ${to}?`}
      description={
        <>
          This conversation is with {name(c.conversation)}, and {to} can't read it.{" "}
          {handsOff && `Hand off gives ${to} a briefing of it, which you can edit first. `}
          If you start fresh, {to} sees your files but nothing that was said here.
        </>
      }
      actions={
        <>
          <Button data-autofocus="" onClick={close}>
            Stay on {name(thread.binding.provider)}
          </Button>
          <Button
            variant={handsOff ? "default" : "key"}
            busy={c.pending === "binding"}
            onClick={() => void fresh()}
          >
            Start fresh on {to}
          </Button>
          {handsOff && (
            <Button variant="key" onClick={handOff}>
              Hand off…
            </Button>
          )}
        </>
      }
    />
  );
}

// Try another approach (product.md §2.11, M4.3): the same first message to any model, from the files
// the task started with, in a worktree of its own. The user picks who tries, sees what's left to run
// it on, agrees to what it may cost when there's something to agree to (M4.6), and starts it. One
// press sends one command; the engine says why when it refuses.
import type { EntityOf } from "@mythra/client";
import type { BindingInput, ThreadId } from "@mythra/protocol";
import { useState } from "react";
import { AccountPicker } from "../composer/AccountPicker.tsx";
import { unavailable } from "../composer/binding.ts";
import { AccessPicker, ModelPicker } from "../composer/pickers.tsx";
import { useCommand } from "../data/commands.ts";
import form from "../handoff/handoff.module.css";
import { bindingOf } from "../handoff/target.ts";
import { useTarget } from "../handoff/useTarget.ts";
import { useTask } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Headroom } from "../usage/Headroom.tsx";
import { StartNotice, useStartGate } from "../usage/StartCheck.tsx";
import styles from "./attempts.module.css";

type Thread = EntityOf<"thread">;

export function TryAnotherDialog({
  thread,
  open,
  onClose,
  onStarted,
}: {
  thread: Thread;
  open: boolean;
  onClose: () => void;
  /** The new attempt's thread, once the engine created it. */
  onStarted: (threadId: string) => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title="Try another approach"
      description={`Starts another attempt at this task in its own worktree, from the files the task started with. It can't see attempt ${thread.label}'s conversation or its changes.`}
    >
      {open && <Body thread={thread} onClose={onClose} onStarted={onStarted} />}
    </Dialog>
  );
}

function Body({
  thread,
  onClose,
  onStarted,
}: {
  thread: Thread;
  onClose: () => void;
  onStarted: (threadId: string) => void;
}) {
  // The task's revision settles which of two windows starts the attempt, so it has to be here.
  const task = useTask(thread.taskId);
  const { providers, models, provider, target, change } = useTarget(thread);
  const [account, setAccount] = useState<string>();
  const start = useCommand("attempt.tryAnother");
  const blocked = target ? unavailable(provider) : undefined;
  const gate = useStartGate({
    provider: target ? provider : undefined,
    account,
    model: target?.model,
    models,
    projectId: thread.projectId,
    runs: 1,
  });

  const pick = (next: Partial<BindingInput>) => {
    if (next.provider && next.provider !== target?.provider) setAccount(undefined);
    change(next);
  };
  const go = async () => {
    if (!target || gate.waits) return;
    const binding = { ...bindingOf(target), ...(account ? { account } : {}) };
    const made = await start.run({ sourceThreadId: thread.id as ThreadId, binding });
    if (made) onStarted(made.result.threadId);
  };

  return (
    <div className={form.body}>
      <div className={form.field}>
        <span className={form.label}>Runs on</span>
        <div className={form.chips}>
          {target ? (
            <>
              <ModelPicker providers={providers} models={models} value={target} onChange={pick} />
              <AccessPicker
                provider={provider}
                permissionMode={target.permissionMode}
                onChange={(permissionMode) => pick({ permissionMode })}
              />
              <AccountPicker provider={provider} value={account} onPick={setAccount} />
            </>
          ) : (
            <span className={form.quiet}>
              {providers.length ? "Loading models…" : "No provider is ready to run it."}
            </span>
          )}
        </div>
        {provider && target && <Headroom provider={provider} account={account} />}
      </div>

      <div className={form.field}>
        <span className={form.label}>First message</span>
        <p className={styles.request}>{task?.request.text ?? "…"}</p>
        <span className={form.quiet}>
          Sent again with any images and skills it had. What you sent after it stays in attempt{" "}
          {thread.label}.
        </span>
      </div>

      <StartNotice gate={gate} yes="Start it anyway" />

      {start.error && (
        <p className={styles.refused} role="alert">
          Not started. {start.error}
        </p>
      )}

      <div className={form.actions}>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="key"
          busy={start.pending}
          disabled={!target || !task || !!blocked || gate.waits || start.disabled}
          {...(blocked ? { tip: blocked } : {})}
          onClick={() => void go()}
        >
          Start attempt
        </Button>
      </div>
    </div>
  );
}

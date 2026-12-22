// Request changes (product.md §2.6, protocol.md §5.4a): the attempt's open findings and failing done
// criteria as one message to its agent. The engine writes the draft when the dialog opens; you read
// it, edit it, and one press sends exactly the text on screen, once. Nothing goes before that, and
// nothing is sent again on its own.
import { type CallArgs, CallError, type CallResult, type EntityOf } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useEffect, useRef, useState } from "react";
import { agentName } from "../composer/binding.ts";
import { useModels } from "../composer/useModels.ts";
import { useCommand } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { plainly } from "../done-when/model.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import rc from "./Receipt.module.css";
import styles from "./RequestChanges.module.css";

type Thread = EntityOf<"thread">;
type Preview = CallResult<"attempt.changesPreview">;
type Refs = CallArgs<"attempt.requestChanges">["refs"];

/** What the engine wrote, or why it couldn't; busy while it's asked (again). */
type Got = { preview?: Preview; error?: string; busy: boolean };

export function RequestChanges({
  thread,
  done,
}: {
  thread: Thread;
  /** The engine took it: what to say. */
  done: (text: string) => void;
}) {
  const client = useClient();
  const [open, setOpen] = useState(false);
  const [{ preview, error, busy }, setGot] = useState<Got>({ busy: false });
  const asked = useRef(0);
  const load = async (before: Got) => {
    const n = ++asked.current;
    setGot({ ...before, busy: true });
    const next = await client
      .call("attempt.changesPreview", { threadId: thread.id as ThreadId })
      .then(
        (preview): Got => ({ preview, busy: false }),
        (err): Got => ({
          error: err instanceof CallError ? err.message : String(err),
          busy: false,
        }),
      );
    if (n === asked.current) setGot(next);
  };
  const provider = String(thread.binding.provider);
  const agent = agentName(useModels([provider]).get(provider), thread.binding.model);
  const close = () => setOpen(false);
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
          void load({ busy: true });
        }}
      >
        Request changes
      </Button>
      <Dialog
        open={open}
        onClose={close}
        wide
        title={`Request changes from attempt ${thread.label}`}
        description={`This goes to ${agent} as your next message, and the attempt goes on from there. Change it as you like: exactly what's here is sent, once.`}
      >
        {preview?.text ? (
          <Message
            key={asked.current}
            thread={thread}
            preview={preview}
            agent={agent}
            close={close}
            sent={(text) => {
              close();
              done(text);
            }}
          />
        ) : (
          <div className={styles.body}>
            {busy ? (
              <p className={rc.quiet} role="status">
                Reading the findings and the files…
              </p>
            ) : error ? (
              <p className={rc.error} role="alert">
                Mythra couldn't write the message. {error}
              </p>
            ) : (
              <p className={rc.quiet}>
                There's nothing to ask for yet: no finding is open, and no Done-when check fails on
                these files. Press a line number in the changes to say what should be different
                there.
              </p>
            )}
            <div className={styles.actions}>
              {error && (
                <Button busy={busy} onClick={() => void load({ error, busy })}>
                  Try again
                </Button>
              )}
              <Button data-autofocus="" onClick={close}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}

/** "2 findings and 1 failing check". */
function fromWords({ findings, criteria }: Preview): string {
  const some = (n: number, one: string) => (n ? [`${n} ${one}${n === 1 ? "" : "s"}`] : []);
  return [...some(findings, "finding"), ...some(criteria, "failing check")].join(" and ");
}

/** What happens to it, as the attempt stands now. */
function whenWords(thread: Thread, agent: string): string {
  if (thread.hold) return "The thread is on hold, so it waits there until you let that go on.";
  if (thread.activeTurnId) return `${agent} is working on it now, so it's sent when this run ends.`;
  return "It's sent right away.";
}

function Message({
  thread,
  preview,
  agent,
  close,
  sent,
}: {
  thread: Thread;
  preview: Preview;
  agent: string;
  close: () => void;
  sent: (text: string) => void;
}) {
  const send = useCommand("attempt.requestChanges");
  const area = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(preview.text);
  // It comes after the dialog opened; read from its start, not from where the caret would be.
  useEffect(() => {
    area.current?.focus();
    area.current?.setSelectionRange(0, 0);
  }, []);
  // Once pressed, what it says stays as it was then: the run it starts isn't one it waits for.
  const [pressed, setPressed] = useState<Thread>();
  const at = (!send.error && pressed) || thread;
  const waits = Boolean(at.hold || at.activeTurnId);
  const go = async () => {
    setPressed(thread);
    const refs = preview.refs.filter((r) => r.kind !== "unknown") as Refs;
    const threadId = thread.id as ThreadId;
    // At the revision on screen, which said what happens to it.
    const r = await send.run({ threadId, text, refs }, { expectRev: thread.rev });
    if (!r) return;
    sent(`${"queueEntryId" in r.result ? "Queued for" : "Sent to"} attempt ${thread.label}`);
  };
  return (
    <div className={styles.body}>
      <textarea
        ref={area}
        className={`${rc.msg} ${styles.text}`}
        aria-label="Message"
        value={text}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
      />
      <p className={styles.facts}>
        From {fromWords(preview)}. {whenWords(at, agent)} Findings stay open until you resolve them.
      </p>
      {send.error && (
        <p className={rc.error} role="alert">
          Not sent. {plainly(send.error)}
        </p>
      )}
      <div className={styles.actions}>
        <Button onClick={close}>Cancel</Button>
        <Button
          variant="key"
          busy={send.pending}
          disabled={send.disabled || !text.trim()}
          onClick={() => void go()}
        >
          {waits ? "Queue for" : "Send to"} attempt {thread.label}
        </Button>
      </div>
    </div>
  );
}

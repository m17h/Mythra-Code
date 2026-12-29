// A thread's composer (screens.md › Composer and its pickers). Enter sends, or queues while the agent
// works; Ctrl+Enter with text steers now, and with an empty field allows the request in front of
// you; Stop (Ctrl+.) stops this thread's agent. Everything it shows is what the engine reports.
import type { BindingInput, ThreadId } from "@mythra/protocol";
import { useRef, useState } from "react";
import { PassageChips } from "../feedback/Chips.tsx";
import { type Taker, useTakesFeedback } from "../feedback/composers.ts";
import { composerGlide } from "../frame/composerGlide.ts";
import { useCapability } from "../thread-about/data.ts";
import { glow } from "../ui/glow.ts";
import { AccountPicker } from "./AccountPicker.tsx";
import { MAIN } from "./accounts.ts";
import { Box } from "./Box.tsx";
import { isLevel } from "./binding.ts";
import styles from "./Composer.module.css";
import { ProviderChange } from "./ProviderChange.tsx";
import { providerName } from "./ProviderLogo.tsx";
import { Note, Notices, QueueRow, SendButton, StopButton, Thumbs, UploadFailed } from "./parts.tsx";
import { AccessPicker, ModelPicker } from "./pickers.tsx";
import { SignedOutNote, signedOut } from "./SignedOutNote.tsx";
import { useStopKey } from "./stopKey.ts";
import { useUploads } from "./uploads.ts";
import { type ThreadComposerModel, useThreadComposer } from "./useThreadComposer.ts";
import { useVoice, type VoiceModel } from "./voice/useVoice.ts";
import { VoiceControl, VoiceNote } from "./voice/VoiceControl.tsx";

export function Composer({ threadId }: { threadId: ThreadId }) {
  const c = useThreadComposer(threadId);
  const fileMentions = useCapability("fileMentions");
  const uploads = useUploads(c.attach);
  const field = useRef<HTMLTextAreaElement>(null);
  // Another provider's model, picked while this one's agent has the conversation.
  const [other, setOther] = useState<Partial<BindingInput> | null>(null);
  const stopRef = useRef<(() => unknown) | undefined>(undefined);
  stopRef.current = c.canStop && !c.stopping ? c.stop : undefined;
  const voice = useVoice({
    field,
    text: c.shown.text,
    setText: c.edit,
    blocked: c.thread && c.thread.state !== "open" ? "This thread is closed" : undefined,
    scope: threadId,
  });

  // Ctrl+. stops the agent of the thread on screen, wherever focus is (keyboard.md › Global); in a
  // sub-agent's thread, that agent only, not the thread mounted under it.
  useStopKey(field, stopRef);

  // The Feedback button beside a selection in the conversation attaches it here.
  const chips = useRef<HTMLUListElement>(null);
  const taker = useRef<Taker>({ count: 0, take: () => {} });
  taker.current = {
    count: c.shown.feedback.length,
    take(passage) {
      const at = c.quote(passage);
      const there = chips.current?.children[at];
      if (there instanceof HTMLElement) glow(there); // attached already: this one
      field.current?.focus();
    },
  };
  useTakesFeedback(threadId, c.thread?.state === "open", taker);

  const { thread, provider } = c;
  if (!thread) return null;
  const binding = thread.binding;
  const subAgent = thread.lineage.kind === "child";
  const hasContent = !!c.shown.text.trim() || c.shown.attachments.length > 0;
  const attachWhy = attachReason(c);
  // The conversation is on the binding's account, so another one takes it along (M3.38).
  const moves = c.conversation === binding.provider;
  const quotes = c.shown.feedback;
  const sendWhy =
    c.blocked ??
    (uploads.uploading ? "Waiting for images to attach" : undefined) ??
    (quotes.length && !hasContent ? "Say what you think of it first" : undefined);
  const placeholder = subAgent
    ? c.busy
      ? "Queue a message for this agent"
      : "Message this agent"
    : c.busy
      ? `Queue a message for ${c.agent}`
      : `Message ${c.agent}`;

  return (
    <div ref={composerGlide} className={styles.wrap} data-docked="" data-draft-kept="">
      {c.queue.map((q) => (
        <QueueRow
          key={q.id}
          entry={q}
          busy={c.pending === q.id}
          sendNow={{
            why:
              q.state === "held" || c.steerable
                ? undefined
                : c.running
                  ? `${c.agent} can't take a message mid-turn. It goes when this turn ends.`
                  : "It goes as soon as the agent is free",
            run: () => void c.sendQueuedNow(q),
          }}
          remove={() => void c.removeQueued(q)}
        />
      ))}
      <Box
        fieldRef={field}
        value={c.shown.text}
        onChange={c.edit}
        placeholder={placeholder}
        label={subAgent ? "Message this agent" : `Message ${c.agent}`}
        away={!c.live}
        mentions={fileMentions && c.live ? { threadId } : undefined}
        recording={voice.phase === "recording"}
        attachWhy={attachWhy}
        addFiles={(files) => uploads.add(files, attachWhy)}
        keys={{
          enter: () => {
            if (!uploads.uploading) void c.submit(false);
          },
          ctrlEnter: (hasText) => {
            if (hasText) {
              if (!uploads.uploading) void c.submit(true);
            } else void c.allowFront();
          },
          escape: () => {
            // In a sub-agent's thread the first Esc with a draft only leaves the field.
            if (!subAgent || !c.shown.text.trim()) return false;
            field.current?.blur();
            return true;
          },
        }}
        thumbs={
          <>
            <PassageChips
              ref={chips}
              threadId={threadId}
              passages={quotes}
              remove={(passage) => {
                c.unquote(passage);
                field.current?.focus();
              }}
            />
            <Thumbs
              attached={c.shown.attachments}
              uploads={uploads.uploads}
              detach={c.detach}
              dismiss={uploads.dismiss}
            />
          </>
        }
      >
        <ModelPicker
          providers={c.choices}
          models={c.models}
          value={{ provider: binding.provider, model: binding.model, effort: binding.effort }}
          onChange={(next) => (c.leaves(next) ? setOther(next) : void c.setBinding(next))}
          subAgent={subAgent}
          disabled={c.blocked}
        />
        <AccessPicker
          provider={provider}
          permissionMode={binding.permissionMode}
          waiting={!provider}
          lastLevel={binding.accessLevel}
          onChange={(permissionMode) => void c.setBinding({ permissionMode })}
          parent={
            subAgent
              ? {
                  name: c.parentAgent ?? "its thread",
                  level: isLevel(c.parent?.binding.accessLevel)
                    ? c.parent.binding.accessLevel
                    : undefined,
                }
              : undefined
          }
          disabled={c.blocked}
        />
        {!subAgent && (
          <AccountPicker
            provider={provider}
            providerId={binding.provider}
            // A thread made before it had a choice is on the user's own sign-in.
            value={binding.account ?? "main"}
            moves={moves}
            onPick={(accountId) =>
              moves ? c.moveAccount(accountId) : c.setBinding({ account: accountId })
            }
            disabled={
              c.blocked ?? (c.running ? "Stop the running turn to change accounts" : undefined)
            }
          />
        )}
        <span className={styles.spacer} />
        <VoiceControl voice={voice} />
        {c.running && <StopButton busy={c.stopping || !c.canStop} onStop={() => void c.stop()} />}
        <SendButton
          queues={c.busy}
          steerHint={c.steerable}
          disabled={!hasContent || !!sendWhy || c.sending}
          reason={hasContent || quotes.length ? sendWhy : undefined}
          onSend={() => void c.submit(false)}
        />
      </Box>
      <Notes c={c} uploads={uploads} voice={voice} />
      <ProviderChange c={c} next={other} close={() => setOther(null)} />
    </div>
  );
}

function attachReason(c: ThreadComposerModel) {
  if (c.blocked) return c.blocked;
  if (c.provider?.capabilities.images !== true) return `${c.agent} can't read images`;
  return;
}

function Notes({
  c,
  uploads,
  voice,
}: {
  c: ThreadComposerModel;
  uploads: ReturnType<typeof useUploads>;
  voice: VoiceModel;
}) {
  const notes = [];
  if (voice.notice) notes.push(<VoiceNote key="voice" voice={voice} />);
  if (!c.live && c.thread?.state === "open")
    notes.push(
      <Note key="away">
        Reconnecting to the engine. Nothing you type is lost; send when it's back.
      </Note>,
    );
  if (c.error)
    notes.push(
      <Note key="error" tone="error" dismiss={c.dismiss}>
        {c.error}
      </Note>,
    );
  if (c.note)
    notes.push(
      <Note key="note" dismiss={c.dismiss}>
        {c.note}
      </Note>,
    );
  if (uploads.uploads.some((u) => u.error))
    notes.push(<UploadFailed key="failed" uploads={uploads.uploads} dismiss={uploads.dismiss} />);
  if (uploads.notice)
    notes.push(
      <Note key="upload" dismiss={uploads.clearNotice}>
        {uploads.notice}
      </Note>,
    );
  if (c.draft.error)
    notes.push(
      <Note key="draft" tone="error">
        Your draft isn't saved yet: {c.draft.error}
      </Note>,
    );
  // Chosen, not sent yet (or picked before Mythra asked): what the next message does.
  if (c.thread && c.conversation && c.conversation !== c.thread.binding.provider)
    notes.push(
      <Note key="fresh">
        {providerName(c.provider)} starts fresh with your next message. It can't see this
        conversation, which is with {providerName(c.providers.get(c.conversation as never))}.
      </Note>,
    );
  // A thread made before it had a choice is on the user's own sign-in.
  const account = c.thread?.binding.account ?? MAIN;
  if (c.live && c.provider && signedOut(c.provider, account))
    notes.push(<SignedOutNote key="signIn" provider={c.provider} account={account} queues />);
  else if (c.provider && c.provider.status !== "ready")
    notes.push(
      <Note key="provider">
        {c.agent} isn't available right now ({String(c.provider.status)}). Messages wait in the
        queue until it is.
      </Note>,
    );
  return <Notices>{notes}</Notices>;
}

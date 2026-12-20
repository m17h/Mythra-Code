// A thread's composer (screens.md › Composer and its pickers). Enter sends, or queues while the agent
// works; Ctrl+Enter with text steers now, and with an empty field allows the request in front of
// you; Stop (Ctrl+.) stops this thread's agent. Everything it shows is what the engine reports.
import type { ThreadId } from "@mythra/protocol";
import { useEffect, useRef } from "react";
import { Box } from "./Box.tsx";
import { isLevel } from "./binding.ts";
import styles from "./Composer.module.css";
import { Note, QueueRow, SendButton, StopButton, Thumbs, UploadFailed } from "./parts.tsx";
import { AccessPicker, ModelPicker } from "./pickers.tsx";
import { useUploads } from "./uploads.ts";
import { type ThreadComposerModel, useThreadComposer } from "./useThreadComposer.ts";
import { useVoice, type VoiceModel } from "./voice/useVoice.ts";
import { VoiceControl, VoiceNote } from "./voice/VoiceControl.tsx";

export function Composer({ threadId }: { threadId: ThreadId }) {
  const c = useThreadComposer(threadId);
  const uploads = useUploads(c.attach);
  const field = useRef<HTMLTextAreaElement>(null);
  const stopRef = useRef<(() => unknown) | undefined>(undefined);
  stopRef.current = c.canStop && !c.stopping ? c.stop : undefined;
  const voice = useVoice({
    field,
    text: c.shown.text,
    setText: c.edit,
    blocked: c.thread && c.thread.state !== "open" ? "This thread is closed" : undefined,
    scope: threadId,
  });

  // Ctrl+. stops the agent of the thread on screen, wherever focus is (keyboard.md › Global).
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "." || !(event.ctrlKey || event.metaKey) || event.repeat) return;
      event.preventDefault();
      void stopRef.current?.();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const { thread, provider } = c;
  if (!thread) return null;
  const binding = thread.binding;
  const subAgent = thread.lineage.kind === "child";
  const hasContent = !!c.shown.text.trim() || c.shown.attachments.length > 0;
  const attachWhy = attachReason(c);
  const sendWhy = c.blocked ?? (uploads.uploading ? "Waiting for images to attach" : undefined);
  const placeholder = subAgent
    ? c.busy
      ? "Queue a message for this agent"
      : "Message this agent"
    : c.busy
      ? `Queue a message for ${c.agent}`
      : `Message ${c.agent}`;

  return (
    <div className={styles.wrap} data-docked="">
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
          <Thumbs
            attached={c.shown.attachments}
            uploads={uploads.uploads}
            detach={c.detach}
            dismiss={uploads.dismiss}
          />
        }
      >
        <ModelPicker
          providers={c.choices}
          models={c.models}
          value={{ provider: binding.provider, model: binding.model, effort: binding.effort }}
          onChange={(next) => void c.setBinding(next)}
          subAgent={subAgent}
          disabled={c.blocked}
        />
        <AccessPicker
          provider={provider}
          permissionMode={binding.permissionMode}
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
        <span className={styles.spacer} />
        <VoiceControl voice={voice} />
        {c.running && <StopButton busy={c.stopping || !c.canStop} onStop={() => void c.stop()} />}
        <SendButton
          queues={c.busy}
          steerHint={c.steerable}
          disabled={!hasContent || !!sendWhy || c.sending}
          reason={hasContent ? sendWhy : undefined}
          onSend={() => void c.submit(false)}
        />
      </Box>
      <Notes c={c} uploads={uploads} voice={voice} />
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
  if (c.provider && c.provider.status !== "ready")
    notes.push(
      <Note key="provider">
        {c.agent} isn't available right now ({String(c.provider.status)}). Messages wait in the
        queue until it is.
      </Note>,
    );
  return notes.length ? <div className={styles.notes}>{notes}</div> : null;
}

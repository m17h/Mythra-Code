// The composer on a new thread (screens.md › New thread): the first message creates the thread with
// it (`thread.create` with `message`), once; with no project it starts a chat (`chat.create`, in a
// private folder the engine makes). Model and access are chosen here and become the binding.
import { type EntityOf, selectConnection } from "@mythra/client";
import type { BlobRef, ThreadId } from "@mythra/protocol";
import { type ReactNode, useRef, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { DiskNote } from "../disk/DiskNote.tsx";
import { composerGlide } from "../frame/composerGlide.ts";
import { SetUpGitNote } from "../newthread/SetUpGitNote.tsx";
import { UncommittedNote } from "../newthread/UncommittedNote.tsx";
import type { Start } from "../newthread/useStart.ts";
import { useCapability } from "../thread-about/data.ts";
import { Box } from "./Box.tsx";
import { unavailable } from "./binding.ts";
import styles from "./Composer.module.css";
import { useSayComposing } from "./composing.ts";
import { BindingChips, useNewBinding } from "./NewBinding.tsx";
import { Note, Notices, SendButton, Thumbs, UploadFailed } from "./parts.tsx";
import { SignedOutNote, signedOut } from "./SignedOutNote.tsx";
import { startsIn } from "./startsIn.ts";
import { describe, Gate, isEmpty, toInput } from "./submit.ts";
import { useUploads } from "./uploads.ts";
import { useVoice } from "./voice/useVoice.ts";
import { VoiceControl, VoiceNote } from "./voice/VoiceControl.tsx";

/** The branch on screen goes along, so a switch in the folder meanwhile changes nothing. */
function startsAt(project: EntityOf<"project">, start: Start | undefined) {
  const kind = startsIn(project);
  return kind === "newWorktree" && start?.branch ? { kind, baseRef: start.branch } : { kind };
}

export function NewThreadComposer({
  project,
  start,
  open,
  context,
}: {
  /** Null: a chat, with no project. */
  project: EntityOf<"project"> | null;
  /** Which branch the thread starts from, and what it wouldn't see. */
  start?: Start | undefined;
  open: (id: ThreadId, projectId: string) => void;
  /** The context row under the box (M2.7's project and checkout chips). */
  context?: ReactNode | undefined;
}) {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const choice = useNewBinding(project);
  const { provider, binding } = choice;
  useSayComposing(choice);
  const canCreate = useCanCall(project ? "thread.create" : "chat.create");
  const chats = useCapability("chats");
  const fileMentions = useCapability("fileMentions");
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<BlobRef[]>([]);
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  const gate = useRef(new Gate()).current;
  const field = useRef<HTMLTextAreaElement>(null);
  const voice = useVoice({ field, text, setText, scope: project ? String(project.id) : "chat" });
  const uploads = useUploads((blob) =>
    setAttachments((now) => (now.some((a) => a.digest === blob.digest) ? now : [...now, blob])),
  );

  const live = connection.phase === "ready" && choice.live;
  const blocked = !live
    ? "Waiting for the engine"
    : !canCreate
      ? `This device can't start ${project ? "threads" : "chats"}`
      : !project && !chats
        ? "This engine can't start chats yet"
        : project && (project.state !== "ready" || project.kind === "unknown")
          ? "This project isn't ready"
          : choice.loading
            ? "Loading your defaults"
            : unavailable(provider);
  const attachWhy =
    blocked ??
    (provider?.capabilities.images === true ? undefined : `${choice.name} can't read images`);
  const empty = isEmpty({ text, attachments });
  const sendWhy =
    blocked ??
    (!binding ? "Choose a model and access first" : undefined) ??
    (uploads.uploading ? "Waiting for images to attach" : undefined);

  async function create() {
    if (empty || sendWhy || !binding) return;
    await gate.run(async () => {
      setSending(true);
      setError(undefined);
      try {
        const message = toInput({ text, attachments });
        if (project) {
          const { result } = await client.call("thread.create", {
            projectId: project.id,
            binding,
            checkout: startsAt(project, start),
            message,
          });
          open(result.threadId, project.id);
        } else {
          const { result } = await client.call("chat.create", { binding, message });
          open(result.threadId, result.projectId);
        }
      } catch (err) {
        setError(describe(err));
      } finally {
        setSending(false);
      }
    });
  }

  return (
    <div ref={composerGlide} className={styles.wrap} data-new="">
      <Box
        fieldRef={field}
        recording={voice.phase === "recording"}
        value={text}
        onChange={setText}
        placeholder={
          project
            ? "Describe a task, or ask about the code"
            : "Ask a question, or think something through"
        }
        label={project ? "Describe a task" : "Ask a question"}
        away={!live}
        // A new chat's folder doesn't exist yet: nothing to mention.
        mentions={fileMentions && live && project ? { projectId: project.id } : undefined}
        attachWhy={attachWhy}
        addFiles={(files) => uploads.add(files, attachWhy)}
        keys={{ enter: () => void create(), ctrlEnter: () => void create() }}
        thumbs={
          <Thumbs
            attached={attachments}
            uploads={uploads.uploads}
            detach={(digest) => setAttachments((now) => now.filter((a) => a.digest !== digest))}
            dismiss={uploads.dismiss}
          />
        }
      >
        <BindingChips choice={choice} disabled={live ? undefined : "Waiting for the engine"} />
        <span className={styles.spacer} />
        <VoiceControl voice={voice} />
        <SendButton
          queues={false}
          steerHint={false}
          disabled={empty || !!sendWhy || sending}
          reason={empty ? undefined : sendWhy}
          onSend={() => void create()}
        />
      </Box>
      {context}
      <Notices>
        <VoiceNote voice={voice} />
        {!live && <Note>Reconnecting to the engine. Nothing you type is lost.</Note>}
        {live && provider && signedOut(provider, binding?.account) && (
          <SignedOutNote provider={provider} account={binding?.account} />
        )}
        {project && start && (
          <UncommittedNote
            projectId={project.id}
            start={start}
            go={() => (empty || sendWhy ? field.current?.focus() : void create())}
          />
        )}
        {project && <SetUpGitNote project={project} />}
        {project && startsIn(project) === "newWorktree" && <DiskNote projectId={project.id} />}
        {error && (
          <Note tone="error" dismiss={() => setError(undefined)}>
            {error}
          </Note>
        )}
        <UploadFailed uploads={uploads.uploads} dismiss={uploads.dismiss} />
        {uploads.notice && <Note dismiss={uploads.clearNotice}>{uploads.notice}</Note>}
      </Notices>
    </div>
  );
}

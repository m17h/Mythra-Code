// The composer on a new thread (screens.md › New thread): the first message creates the thread with
// it (`thread.create` with `message`), once; with no project it starts a chat (`chat.create`, in a
// private folder the engine makes). Model and access are chosen here and become the binding.
import { type EntityOf, selectConnection, selectSettings } from "@mythra/client";
import type { BindingInput, BlobRef, ThreadId } from "@mythra/protocol";
import { type ReactNode, useRef, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient, useProviders, useSelector } from "../data/hooks.ts";
import { useCapability } from "../thread-about/data.ts";
import { AccountPicker } from "./AccountPicker.tsx";
import { Box } from "./Box.tsx";
import { accessChoices, agentName, unavailable } from "./binding.ts";
import styles from "./Composer.module.css";
import { Note, SendButton, Thumbs, UploadFailed } from "./parts.tsx";
import { AccessPicker, ModelPicker } from "./pickers.tsx";
import { describe, Gate, isEmpty, toInput } from "./submit.ts";
import { useUploads } from "./uploads.ts";
import { useModels } from "./useModels.ts";
import { useVoice } from "./voice/useVoice.ts";
import { VoiceControl, VoiceNote } from "./voice/VoiceControl.tsx";

export function NewThreadComposer({
  project,
  open,
  context,
}: {
  /** Null: a chat, with no project. */
  project: EntityOf<"project"> | null;
  open: (id: ThreadId, projectId: string) => void;
  /** The context row under the box (M2.7's project and checkout chips). */
  context?: ReactNode | undefined;
}) {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const settings = useSelector(selectSettings);
  const { status, providers } = useProviders();
  const list = [...providers.values()].filter((p) => p.id !== "unknown");
  const models = useModels(list.map((p) => String(p.id)));
  const canCreate = useCanCall(project ? "thread.create" : "chat.create");
  const chats = useCapability("chats");
  const fileMentions = useCapability("fileMentions");
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<BlobRef[]>([]);
  const [chosen, setChosen] = useState<Partial<BindingInput>>({});
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  const gate = useRef(new Gate()).current;
  const field = useRef<HTMLTextAreaElement>(null);
  const voice = useVoice({ field, text, setText, scope: project ? String(project.id) : "chat" });
  const uploads = useUploads((blob) =>
    setAttachments((now) => (now.some((a) => a.digest === blob.digest) ? now : [...now, blob])),
  );

  // Defaults: what was chosen here, else the project's, else the user's settings, else the
  // provider's own default model and its "Ask first" mode.
  const providerId =
    chosen.provider ??
    project?.defaultProvider ??
    list.find((p) => p.status === "ready")?.id ??
    list[0]?.id;
  const provider = providerId ? providers.get(providerId) : undefined;
  const defaults = providerId
    ? settings?.providers[providerId as BindingInput["provider"]]
    : undefined;
  const options = models.get(String(providerId)) ?? [];
  const model =
    chosen.model ??
    (project && project.defaultProvider === providerId ? project.defaultModel : undefined) ??
    defaults?.defaultModel ??
    options.find((m) => m.default)?.id ??
    options[0]?.id;
  const effort = chosen.effort !== undefined ? chosen.effort : (defaults?.defaultEffort ?? null);
  const modes = accessChoices(provider?.capabilities.permissionModes);
  const permissionMode =
    chosen.permissionMode ??
    defaults?.defaultPermissionMode ??
    modes.find((c) => c.level === "ask")?.mode.id ??
    modes[0]?.mode.id;

  const live = connection.phase === "ready" && status?.phase === "live";
  const blocked = !live
    ? "Waiting for the engine"
    : !canCreate
      ? `This device can't start ${project ? "threads" : "chats"}`
      : !project && !chats
        ? "This engine can't start chats yet"
        : project && (project.state !== "ready" || project.kind === "unknown")
          ? "This project isn't ready"
          : unavailable(provider);
  const attachWhy =
    blocked ??
    (provider?.capabilities.images === true
      ? undefined
      : `${agentName(options, model)} can't read images`);
  const empty = isEmpty({ text, attachments });
  const sendWhy =
    blocked ??
    (!model || !permissionMode ? "Choose a model and access first" : undefined) ??
    (uploads.uploading ? "Waiting for images to attach" : undefined);

  async function create() {
    if (empty || sendWhy || !provider || !model || !permissionMode) return;
    await gate.run(async () => {
      setSending(true);
      setError(undefined);
      try {
        const binding = {
          provider: provider.id as BindingInput["provider"],
          model,
          effort,
          permissionMode,
          // Absent: the provider's default account (M3.38).
          ...(chosen.account ? { account: chosen.account } : {}),
        };
        const message = toInput({ text, attachments });
        if (project) {
          const { result } = await client.call("thread.create", {
            projectId: project.id,
            binding,
            checkout: project.kind === "git" ? { kind: "newWorktree" } : { kind: "projectFolder" },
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
    <div className={styles.wrap} data-new="">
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
        <ModelPicker
          providers={list}
          models={models}
          value={{ provider: String(providerId ?? ""), model: model ?? "", effort }}
          onChange={(next) =>
            setChosen((now) =>
              next.provider && next.provider !== providerId
                ? { ...without(without(now, "permissionMode"), "account"), ...next }
                : { ...now, ...next },
            )
          }
          disabled={live ? undefined : "Waiting for the engine"}
        />
        <AccessPicker
          provider={provider}
          permissionMode={permissionMode ?? ""}
          onChange={(id) => setChosen((now) => ({ ...now, permissionMode: id }))}
          disabled={live ? undefined : "Waiting for the engine"}
        />
        <AccountPicker
          provider={provider}
          value={chosen.account}
          onPick={(account) => setChosen((now) => ({ ...now, account }))}
          disabled={live ? undefined : "Waiting for the engine"}
        />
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
      <div className={styles.notes}>
        <VoiceNote voice={voice} />
        {!live && <Note>Reconnecting to the engine. Nothing you type is lost.</Note>}
        {error && (
          <Note tone="error" dismiss={() => setError(undefined)}>
            {error}
          </Note>
        )}
        <UploadFailed uploads={uploads.uploads} dismiss={uploads.dismiss} />
        {uploads.notice && <Note dismiss={uploads.clearNotice}>{uploads.notice}</Note>}
      </div>
    </div>
  );
}

function without<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const { [key]: _gone, ...rest } = value;
  return rest;
}

// One instruction file: shown as it is and, after Edit, a plain text editor (M3.17). It is edited
// against the revision it was read at. A save that finds the file changed is refused by the engine and
// nothing is written; the user's text stays here and they choose: load the file's version, or save
// theirs over the version they now know about.
import type { ProjectId } from "@mythra/protocol";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useClient } from "../data/hooks.ts";
import { clock } from "../locale.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { matches } from "../ui/keys.ts";
import { onlyImportsAgents } from "./config.ts";
import { DiscardDialog, useUnsavedGuard } from "./Discard.tsx";
import { message, saveInstructionFile, useEngineQuery } from "./data.ts";
import styles from "./Editor.module.css";
import { PIcon } from "./icons.tsx";

export interface EditorFile {
  /** What `instructions.read` takes: relPath for a project file, the path otherwise. */
  readPath: string;
  /** Null for files that can't be changed here. */
  relPath: string | null;
  label: string;
  /** Why it can't be changed here, in words. */
  readOnly?: string | undefined;
}

export function Editor({
  projectId,
  file,
  note,
  foot,
  onSaved,
  onDirty,
  onShowAgents,
}: {
  projectId: ProjectId;
  file: EditorFile;
  /** `note` and `foot` can replace the file's text, so they're away while it's being edited. */
  note?: ReactNode;
  foot?: ReactNode;
  onSaved: () => void;
  /** Whether there are edits that would be lost if the editor went away. */
  onDirty: (dirty: boolean) => void;
  /** Set when this is a CLAUDE.md that imports AGENTS.md: shows that file. */
  onShowAgents?: (() => void) | undefined;
}) {
  const client = useClient();
  const read = useEngineQuery("instructions.read", { projectId, path: file.readPath });
  const [base, setBase] = useState<{ text: string; revision: string | null }>();
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [state, setState] = useState<
    | { kind: "idle" | "saving" | "conflict" }
    | { kind: "saved"; at: Date }
    | { kind: "failed"; error: string }
  >({ kind: "idle" });
  const lock = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);

  // A fresh read replaces what's shown only when there are no unsaved edits.
  const data = read.data;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new read resets the text
  useEffect(() => {
    if (!data) return;
    const next = {
      text: String(data.text),
      revision: data.revision ? String(data.revision) : null,
    };
    if (!base || draft === base.text) {
      setBase(next);
      setDraft(next.text);
    }
  }, [data]);

  const editable = Boolean(data?.editable) && file.relPath !== null;
  const dirty = editing && base !== undefined && draft !== base.text;
  const guard = useUnsavedGuard(dirty);
  const tellDirty = useRef(onDirty);
  tellDirty.current = onDirty;
  useEffect(() => {
    tellDirty.current(dirty);
    return () => tellDirty.current(false);
  }, [dirty]);

  function edit() {
    setEditing(true);
    setState({ kind: "idle" });
    // Start from what is on disk now, not from what was there when the page opened.
    read.refresh();
    field.current?.focus();
  }

  function stop() {
    setAsking(false);
    setEditing(false);
    if (state.kind !== "saved") setState({ kind: "idle" });
    if (!dirty) return;
    // Back to the file, which may have changed since.
    setDraft(base?.text ?? "");
    read.refresh();
  }

  async function save(expectedRevision: string | null) {
    if (lock.current || !file.relPath) return;
    lock.current = true;
    setState({ kind: "saving" });
    const out = await saveInstructionFile((args) => client.call("instructions.write", args), {
      projectId,
      relPath: file.relPath,
      text: draft,
      expectedRevision,
    });
    lock.current = false;
    if (out.kind === "saved") {
      setBase({ text: draft, revision: out.revision });
      setState({ kind: "saved", at: new Date() });
      onSaved();
    } else setState(out);
  }

  /** After a conflict, and only when the user asks: save over the version on disk now. */
  async function saveMineAnyway() {
    try {
      const now = await client.call("instructions.read", { projectId, path: file.readPath });
      await save(now.revision ? String(now.revision) : null);
    } catch (err) {
      setState({ kind: "failed", error: message(err) });
    }
  }

  function loadTheirs() {
    setBase(undefined);
    setDraft("");
    setState({ kind: "idle" });
    read.refresh();
  }

  const canSave = dirty && state.kind !== "saving" && state.kind !== "conflict";
  const onKey = (e: KeyboardEvent) => {
    if (matches(e.nativeEvent, "Ctrl+S")) {
      e.preventDefault();
      if (canSave) void save(base?.revision ?? null);
    } else if (e.key === "Escape" && editing && e.target === field.current) {
      // The first Esc leaves the field (the draft is kept); the next one closes the layer.
      e.stopPropagation();
      field.current?.blur();
    }
  };

  const status =
    data && !editable
      ? (file.readOnly ?? "Read only")
      : state.kind === "saving"
        ? "Saving…"
        : dirty
          ? "Not saved"
          : state.kind === "saved"
            ? `Saved ${clock(state.at)}`
            : "";
  const lines = Math.max(1, draft.split("\n").length);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+S and Esc for the field inside
    <div className={styles.editor} data-editing={editing || undefined} onKeyDown={onKey}>
      <div className={styles.head}>
        <PIcon name="file" />
        <span className={styles.path}>{file.label}</span>
        <span className={styles.end}>
          <span className={styles.status} role="status">
            {state.kind === "saved" && !dirty && <Icon name="check" size={14} />}
            {status}
          </span>
          {editable && !editing && (
            <Button size="sm" icon="pencil" disabled={!base} onClick={edit}>
              Edit
            </Button>
          )}
          {editable && editing && (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={state.kind === "saving"}
                onClick={() => (dirty ? setAsking(true) : stop())}
              >
                {dirty ? "Cancel" : "Stop editing"}
              </Button>
              <Button
                size="sm"
                variant={dirty ? "key" : "default"}
                kbd="Ctrl+S"
                tip="Save"
                busy={state.kind === "saving"}
                disabled={!canSave}
                onClick={() => void save(base?.revision ?? null)}
              >
                Save
              </Button>
            </>
          )}
        </span>
      </div>
      {state.kind === "conflict" && (
        <div className={styles.note} role="alert">
          <Icon name="x-circle" size={14} />
          <span className={styles.noteText}>
            {file.label} changed on disk since you opened it, so nothing was saved. Your edits are
            still here.
          </span>
          <Button size="sm" onClick={loadTheirs}>
            Load the file's version
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void saveMineAnyway()}>
            Save mine over it
          </Button>
        </div>
      )}
      {state.kind === "failed" && (
        <div className={styles.failed} role="alert">
          <Icon name="x-circle" size={14} />
          <span className={styles.noteText}>
            Couldn't save {file.label}. {state.error}
          </span>
        </div>
      )}
      {!editing && note}
      {!editing && onShowAgents && base && (
        <div className={styles.pointer}>
          <span className={styles.noteText}>
            {onlyImportsAgents(base.text)
              ? "This file only points to AGENTS.md. The rules are there, so change them there."
              : "This file brings in AGENTS.md and adds its own text."}
          </span>
          <Button size="sm" onClick={onShowAgents}>
            Show AGENTS.md
          </Button>
        </div>
      )}
      {read.error && <div className={styles.calm}>Couldn't read it · {read.error}</div>}
      {data?.reason && (
        <div className={styles.calm}>
          {data.reason === "tooLarge"
            ? "This file is too large to edit here."
            : data.reason === "unsupportedEncoding"
              ? "This file isn't UTF-8 text, so it can't be edited here."
              : "This file can't be read."}
        </div>
      )}
      {(editing || (!read.error && !data?.reason)) && (
        <div className={styles.body}>
          <pre className={styles.gutter} aria-hidden="true">
            {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
          </pre>
          <textarea
            ref={field}
            className={styles.text}
            aria-label={file.label}
            value={base ? draft : ""}
            placeholder={base ? undefined : "Loading…"}
            readOnly={!editing || !base}
            spellCheck={editing}
            wrap="off"
            rows={lines}
            onChange={(e) => {
              setDraft(e.target.value);
              if (state.kind !== "conflict" && state.kind !== "saving") setState({ kind: "idle" });
            }}
          />
        </div>
      )}
      {!editing && foot && (
        <div className={styles.foot}>
          <span className={styles.footMain}>{foot}</span>
        </div>
      )}
      <DiscardDialog
        open={asking || guard.blocked}
        label={file.label}
        onKeep={() => {
          setAsking(false);
          guard.stay();
        }}
        onDiscard={() => (guard.blocked ? guard.leave() : stop())}
      />
    </div>
  );
}

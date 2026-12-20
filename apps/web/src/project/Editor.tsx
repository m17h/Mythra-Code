// One instruction file, edited against the revision it was read at (M3.17). A save that finds the
// file changed is refused by the engine and nothing is written; the user's text stays here and they
// choose: load the file's version, or save theirs over the version they now know about.
import type { ProjectId } from "@mythra/protocol";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { matches } from "../ui/keys.ts";
import { message, saveInstructionFile, useEngineQuery } from "./data.ts";
import styles from "./Editor.module.css";
import { PIcon } from "./icons.tsx";

export interface EditorFile {
  /** What `instructions.read` takes: relPath for a project file, the path otherwise. */
  readPath: string;
  /** Absolute, for Open in editor. */
  path: string;
  /** Null for files outside the project (they're read-only). */
  relPath: string | null;
  label: string;
  meta?: string | undefined;
}

export function Editor({
  projectId,
  file,
  note,
  foot,
  onSaved,
}: {
  projectId: ProjectId;
  file: EditorFile;
  note?: ReactNode;
  foot?: ReactNode;
  onSaved: () => void;
}) {
  const client = useClient();
  const read = useEngineQuery("instructions.read", { projectId, path: file.readPath });
  const open = useCommand("host.openInEditor");
  const [base, setBase] = useState<{ text: string; revision: string | null }>();
  const [draft, setDraft] = useState("");
  const [state, setState] = useState<
    | { kind: "idle" | "saving" | "conflict" }
    | { kind: "saved"; at: Date }
    | { kind: "failed"; error: string }
  >({ kind: "idle" });
  const lock = useRef(false);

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
  const dirty = base !== undefined && draft !== base.text;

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

  const onKey = (e: KeyboardEvent) => {
    if (matches(e.nativeEvent, "Ctrl+S")) {
      e.preventDefault();
      if (dirty && editable) void save(base?.revision ?? null);
    } else if (e.key === "Escape") {
      // The first Esc leaves the field (the draft is kept); the next one closes the layer.
      e.stopPropagation();
      (e.target as HTMLElement).blur();
    }
  };

  const lines = Math.max(1, draft.split("\n").length);
  return (
    <div className={styles.editor}>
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
      {note}
      <div className={styles.head}>
        <PIcon name="file" />
        <span className={styles.path}>{file.label}</span>
        {file.meta && <span className={styles.meta}>{file.meta}</span>}
        <span className={styles.end}>
          <Button
            size="sm"
            variant="ghost"
            disabled={open.disabled}
            onClick={() => void open.run({ path: file.path })}
          >
            <PIcon name="external" />
            Open in editor
          </Button>
        </span>
      </div>
      {read.error && <div className={styles.calm}>Couldn't read it · {read.error}</div>}
      {data?.reason && (
        <div className={styles.calm}>
          {data.reason === "tooLarge"
            ? "This file is too large to edit here. Open it in your editor."
            : data.reason === "unsupportedEncoding"
              ? "This file isn't UTF-8 text, so it can't be edited here."
              : "This file can't be read."}
        </div>
      )}
      {!read.error && !data?.reason && (
        // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+S and Esc for the field inside
        <div className={styles.body} onKeyDown={onKey}>
          <pre className={styles.gutter} aria-hidden="true">
            {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
          </pre>
          <textarea
            className={styles.text}
            aria-label={file.label}
            value={base ? draft : ""}
            placeholder={base ? undefined : "Loading…"}
            readOnly={!editable || !base}
            spellCheck={false}
            wrap="off"
            rows={lines}
            onChange={(e) => {
              setDraft(e.target.value);
              if (state.kind !== "conflict") setState({ kind: "idle" });
            }}
          />
        </div>
      )}
      <div className={styles.foot}>
        {foot && <span className={styles.footMain}>{foot}</span>}
        <span className={styles.end}>
          <span className={styles.meta} aria-live="polite">
            {!editable && data
              ? file.relPath === null
                ? "Read only here · Agent Relay keeps it"
                : "Read only"
              : state.kind === "saving"
                ? "Saving…"
                : state.kind === "failed"
                  ? state.error
                  : dirty
                    ? "Not saved"
                    : state.kind === "saved"
                      ? `Saved ${state.at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                      : ""}
          </span>
          {editable && (
            <Button
              size="sm"
              variant={dirty ? "key" : "default"}
              kbd="Ctrl+S"
              tip="Save"
              busy={state.kind === "saving"}
              disabled={!dirty || state.kind === "saving" || state.kind === "conflict"}
              onClick={() => void save(base?.revision ?? null)}
            >
              Save
            </Button>
          )}
        </span>
      </div>
    </div>
  );
}

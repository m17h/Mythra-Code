import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { Check, Copy, Eye, FilePlus2, Pencil, RotateCcw, Trash2 } from "lucide-react";
import type { Provider } from "../types";
import { confirmDialog } from "../lib/confirmDialog";
import { appendInstructionText, instructionFileCreatable, instructionFileIsEditable, instructionFileName, MAX_INSTRUCTION_FILE_BYTES, PROVIDER_DISPLAY_NAMES, registerInstructionFileFlusher, type InstructionFileDescriptor, type InstructionFileFamily, type InstructionFileIO, type LegacyInstructionBlock } from "../lib/instructionFiles";
import { ProviderLogo } from "./BrandLogos";
import "./InstructionFileEditor.css";

export interface InstructionEditorState {
  dirty: boolean;
  saving: boolean;
  failed: boolean;
}

export interface InstructionFileEditorHandle {
  /**
   * Adds text to the end of the file and saves it now, creating the file when
   * it is missing. Rejects, with the draft retained, when the save fails or the
   * editor is waiting on a reload.
   */
  append(text: string): Promise<void>;
}

interface EditorSession {
  base: InstructionFileDescriptor | null;
  /** The base is a placeholder for a missing file; the first save creates it. */
  creating: boolean;
  /** A create succeeded; a "missing" snapshot taken before it must not roll the editor back. */
  created: boolean;
  draft: string;
  saving: boolean;
  reloading: boolean;
  confirming: boolean;
  available: boolean;
  phase: "idle" | "waiting" | "saving" | "saved" | "error" | "conflict";
  message: string;
  requiresReload: boolean;
  recoveryRequired: boolean;
  saveUncertain: boolean;
}

interface EditorController {
  session: { current: EditorSession };
  timer: { current: ReturnType<typeof window.setTimeout> | null };
  nextSaveAt: { current: number };
  running: { current: Promise<void> | null };
  callbacks: { current: {
    io: InstructionFileIO;
    onSaved?: (file: InstructionFileDescriptor) => void;
    onStateChange?: (state: InstructionEditorState) => void;
    currentSource: boolean;
  } };
  ioKey: string;
  listeners: Set<() => void>;
  supersededRevisions: Set<string>;
}

// Memory-only owners survive a component remount, including in-flight writes
// and retained error drafts. Contents are never persisted to a separate store.
const editorControllers = new Map<string, EditorController>();
const controllerKey = (ioKey: string, file: Pick<InstructionFileDescriptor, "provider" | "path">) => `${ioKey}\u0000${file.provider}\u0000${file.path}`;

/** Keep earlier paths with unresolved drafts reachable after their owner remounts. */
export function retainedInstructionEditorFiles(ioKey: string): InstructionFileDescriptor[] {
  return [...editorControllers.values()].flatMap((controller) => {
    if (controller.ioKey !== ioKey) return [];
    const state = controller.session.current;
    if (!state.base) return [];
    const pending = state.draft !== state.base.content || state.saving || state.reloading || state.confirming
      || state.phase === "error" || state.phase === "conflict";
    return pending ? [state.base] : [];
  });
}

function rememberSupersededRevision(controller: EditorController, revision: string | null): void {
  if (!revision) return;
  controller.supersededRevisions.add(revision);
  if (controller.supersededRevisions.size > 64) {
    const oldest = controller.supersededRevisions.values().next().value;
    if (oldest) controller.supersededRevisions.delete(oldest);
  }
}

const SAVE_DELAY_MS = 500;
const tooLarge = (value: string) => new TextEncoder().encode(value).length > MAX_INSTRUCTION_FILE_BYTES;
const TOO_LARGE_MESSAGE = "This draft is over the 128 KB file limit. Shorten it to save.";

function writable(file: InstructionFileDescriptor, io: InstructionFileIO): boolean {
  return instructionFileIsEditable(file) || (file.status === "missing" && Boolean(io.create) && instructionFileCreatable(file));
}

/**
 * Edits one instruction file in place: autosaves after a short pause, checks
 * the file's revision on every write, and keeps the draft through conflicts,
 * uncertain saves and remounts. A missing file offers "Create"; the first save
 * creates it. Remains mounted when its surface is hidden; only the textarea is
 * collapsed, and hiding flushes the last keystroke.
 */
export const InstructionFileEditor = forwardRef<InstructionFileEditorHandle, {
  file: InstructionFileDescriptor;
  io: InstructionFileIO;
  /** The surface holding this editor is showing. Hiding it flushes and collapses. */
  visible: boolean;
  /** The file is part of the latest discovery, not a retired path kept for its draft. */
  currentSource: boolean;
  /** Show the text area without a click. */
  defaultExpanded?: boolean;
  /** How the textarea is named for assistive technology, for example "Global CLAUDE.md". */
  label?: string;
  placeholder?: string;
  rows?: number;
  onSaved?: (file: InstructionFileDescriptor) => void;
  onStateChange?: (state: InstructionEditorState) => void;
  /** View only: the file can be read but not edited or created here (the surface says why). */
  viewOnly?: boolean;
}>(function InstructionFileEditor({ file, io, visible, currentSource, defaultExpanded = false, label, placeholder, rows = 10, onSaved, onStateChange, viewOnly = false }, ref) {
  const [controller] = useState<EditorController>(() => {
    const key = controllerKey(io.key, file);
    const existing = editorControllers.get(key);
    if (existing) return existing;
    const created: EditorController = {
      session: { current: {
        base: instructionFileIsEditable(file) ? file : null,
        creating: false,
        created: false,
        draft: file.content ?? "",
        saving: false,
        reloading: false,
        confirming: false,
        available: writable(file, io) && currentSource,
        phase: "idle",
        message: "",
        requiresReload: false,
        recoveryRequired: false,
        saveUncertain: false,
      } },
      timer: { current: null },
      nextSaveAt: { current: 0 },
      running: { current: null },
      callbacks: { current: { io, onSaved, onStateChange, currentSource } },
      ioKey: io.key,
      listeners: new Set(),
      supersededRevisions: new Set(),
    };
    editorControllers.set(key, created);
    return created;
  });
  const { session, timer, nextSaveAt, running, callbacks } = controller;
  const [view, setView] = useState(() => ({ ...session.current }));
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [copied, setCopied] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const editorId = useId();
  callbacks.current = { io, onSaved, onStateChange, currentSource };
  const name = instructionFileName(file);
  const publish = useCallback(() => {
    const state = session.current;
    for (const update of controller.listeners) update();
    callbacks.current.onStateChange?.({
      dirty: Boolean(state.base && state.draft !== state.base.content),
      saving: state.saving || state.reloading || state.confirming,
      failed: state.phase === "error" || state.phase === "conflict",
    });
  }, [callbacks, controller, session]);
  useEffect(() => {
    const update = () => setView({ ...session.current });
    controller.listeners.add(update);
    publish();
    return () => { controller.listeners.delete(update); };
  }, [controller, publish, session]);
  const clearTimer = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, [timer]);

  const flush = useCallback(async function flush(force = false): Promise<void> {
    if (force) {
      clearTimer();
      nextSaveAt.current = 0;
    }
    if (running.current) {
      await running.current;
      if (force) await flush(true);
      return;
    }
    const state = session.current;
    if (!state.base || state.draft === state.base.content) return;
    if (state.requiresReload) throw new Error("The instruction file requires reload or recovery.");
    if (state.reloading || state.confirming || state.phase === "error" || state.phase === "conflict") {
      throw new Error("The instruction file has unsaved edits.");
    }
    // The write validates this exact revision and target on disk. A failed or
    // pending full discovery does not invalidate a successful file receipt.
    const { io: currentIo } = callbacks.current;
    if (!state.available || !callbacks.current.currentSource || (state.creating && !currentIo.create)) {
      state.phase = "error";
      state.message = "The original file is no longer available here. Your draft is retained; reload the file or copy your draft.";
      publish();
      throw new Error("The instruction file source is unavailable.");
    }
    if (tooLarge(state.draft)) {
      state.phase = "error";
      state.message = TOO_LARGE_MESSAGE;
      publish();
      throw new Error("The instruction draft exceeds the file limit.");
    }
    const content = state.draft;
    const base = state.base;
    const creating = state.creating;
    state.saving = true;
    state.phase = "saving";
    state.message = "";
    publish();
    const write = (async () => {
      try {
        const saved = creating
          ? await currentIo.create!(base.provider, base.path, content)
          : await currentIo.save(base, content);
        // A successful response must describe the exact saved snapshot and target.
        if (saved.path !== base.path || saved.provider !== base.provider || saved.content !== content || !instructionFileIsEditable(saved)) {
          throw new Error("INSTRUCTION_SAVED_RELOAD");
        }
        rememberSupersededRevision(controller, base.revision);
        state.base = saved;
        state.creating = false;
        if (creating) state.created = true;
        state.available = true;
        state.phase = state.draft === content ? "saved" : "waiting";
        state.message = "";
        state.requiresReload = false;
        state.recoveryRequired = false;
        state.saveUncertain = false;
        callbacks.current.onSaved?.(saved);
      } catch (reason) {
        // Raw failures can include local secrets. Display only fixed messages.
        // Global and project commands share suffixes: GLOBAL_INSTRUCTION_* / PROJECT_INSTRUCTION_*.
        const errorCode = typeof reason === "string" ? reason : reason instanceof Error ? reason.message : "";
        const conflict = errorCode.includes("INSTRUCTION_CONFLICT");
        const savedNeedsReload = errorCode.includes("INSTRUCTION_SAVED_RELOAD");
        const recoveryRequired = errorCode.includes("INSTRUCTION_RECOVERY_REQUIRED");
        const saveUncertain = errorCode.includes("INSTRUCTION_SAVE_UNCERTAIN");
        state.requiresReload = savedNeedsReload || recoveryRequired || saveUncertain;
        state.recoveryRequired = recoveryRequired;
        state.saveUncertain = saveUncertain;
        state.phase = conflict || state.requiresReload ? "conflict" : "error";
        state.message = recoveryRequired
          ? "Saving needs recovery. The original file may be retained in a backup beside it, and its current location could not be confirmed. Your draft is retained. Inspect the file and retained backups, then reload before making further edits."
          : saveUncertain
          ? "The save outcome could not be confirmed; the file may have changed. Your latest draft is retained. Reload before making further edits."
          : savedNeedsReload
          ? "The file was saved, but its new revision could not be confirmed. Your latest draft is retained. Reload before making further edits."
          : conflict && creating
          ? `${name} was created outside this editor. Your draft is retained; copy it, then reload the file.`
          : conflict
          ? "The file changed outside this editor. Your draft is retained; reload the file before editing again, or copy your draft."
          : creating
          ? `Couldn't create ${name}. Your draft is retained. Check folder access, then retry.`
          : "Couldn't save the file. Your draft is retained. Check file access, then retry.";
        clearTimer();
        throw new Error(state.requiresReload ? "Instruction file needs reload or recovery." : conflict ? "Instruction file changed externally." : "Instruction file save failed.");
      } finally {
        state.saving = false;
        publish();
      }
    })();
    running.current = write;
    try {
      await write;
    } finally {
      if (running.current === write) running.current = null;
    }
    if (state.draft !== state.base?.content) {
      const delay = nextSaveAt.current - Date.now();
      clearTimer();
      if (force || delay <= 0) await flush(force);
      else timer.current = window.setTimeout(() => { timer.current = null; void flush().catch(() => {}); }, delay);
    }
  }, [callbacks, clearTimer, controller, name, nextSaveAt, publish, running, session, timer]);

  useEffect(() => registerInstructionFileFlusher(() => flush(true)), [flush]);
  useEffect(() => () => clearTimer(), [clearTimer]);
  useEffect(() => {
    const state = session.current;
    state.available = writable(file, callbacks.current.io) && currentSource;
    if (state.saving || state.reloading || state.confirming) return;
    if (state.requiresReload) {
      // Discovery alone cannot assert that an uncertain replacement/recovery
      // was resolved; keep the message and draft until explicit editor reload.
      publish();
      return;
    }
    // A prop captured before the receipt must not roll the editor back after save.
    if (currentSource && file.revision && controller.supersededRevisions.has(file.revision)) return;
    if (file.status === "missing" && state.created) return;
    if (file.status !== "missing") state.created = false;
    const dirty = Boolean(state.base && state.draft !== state.base.content);
    if (state.creating) {
      // Still missing: the placeholder stays until the first save creates it.
      if (file.status === "missing" && currentSource) { publish(); return; }
      if (dirty) {
        clearTimer();
        state.phase = "conflict";
        state.message = instructionFileIsEditable(file)
          ? `${name} was created outside this editor. Your draft is retained; copy it, then reload the file.`
          : "This file is no longer available here. Your draft is retained; copy it before closing.";
      } else {
        state.creating = false;
        state.base = instructionFileIsEditable(file) ? file : null;
        state.draft = file.content ?? "";
        state.phase = "idle";
        state.message = "";
      }
      publish();
      return;
    }
    if (dirty) {
      if (!currentSource || !instructionFileIsEditable(file) || file.revision !== state.base?.revision) {
        clearTimer();
        state.phase = "conflict";
        state.message = "The file changed or is no longer available. Your draft is retained; reload the file or copy your draft.";
      }
    } else if (instructionFileIsEditable(file)) {
      if (file.revision !== state.base?.revision) {
        state.base = file;
        state.draft = file.content ?? "";
        state.phase = "idle";
        state.message = "";
        state.requiresReload = false;
        state.recoveryRequired = false;
        state.saveUncertain = false;
      }
    } else if (state.base && currentSource && file.status === "missing") {
      // Removed outside the app with nothing unsaved here: offer Create again.
      state.base = null;
      state.draft = "";
      state.phase = "idle";
      state.message = "";
    }
    publish();
  }, [callbacks, clearTimer, controller, currentSource, file, name, publish, session, view.saving, view.reloading, view.confirming]);
  useEffect(() => {
    if (!visible) {
      if (!defaultExpanded) setExpanded(false);
      // Navigation and closing flush the final keystroke while this owner stays mounted.
      void flush(true).catch(() => {});
    }
  }, [defaultExpanded, flush, visible]);
  useEffect(() => {
    if (!copied) return;
    const reset = window.setTimeout(() => setCopied(false), 1_600);
    return () => window.clearTimeout(reset);
  }, [copied]);

  const scheduleSave = (state: EditorSession) => {
    clearTimer();
    if (state.phase === "conflict") return;
    if (tooLarge(state.draft)) {
      state.phase = "error";
      state.message = TOO_LARGE_MESSAGE;
      return;
    }
    state.phase = state.saving ? "saving" : state.draft === state.base?.content ? "saved" : "waiting";
    state.message = "";
    nextSaveAt.current = Date.now() + SAVE_DELAY_MS;
    if (state.phase !== "saved") timer.current = window.setTimeout(() => { timer.current = null; void flush().catch(() => {}); }, SAVE_DELAY_MS);
  };
  const change = (content: string) => {
    const state = session.current;
    state.draft = content;
    scheduleSave(state);
    publish();
  };
  const beginCreate = useCallback(() => {
    const state = session.current;
    if (state.base || file.status !== "missing" || !callbacks.current.io.create || !instructionFileCreatable(file) || !callbacks.current.currentSource) return false;
    state.base = { ...file, content: "", revision: null, status: "missing", error: null };
    state.creating = true;
    state.draft = "";
    state.phase = "idle";
    state.message = "";
    publish();
    return true;
  }, [callbacks, file, publish, session]);

  useImperativeHandle(ref, () => ({
    async append(text: string) {
      const state = session.current;
      if (viewOnly) throw new Error("This file can't be edited here.");
      if (!state.base && !beginCreate()) throw new Error("This file can't be edited here.");
      if (state.requiresReload || state.reloading || state.confirming || state.phase === "conflict") {
        throw new Error("Resolve this file's save state first.");
      }
      state.draft = appendInstructionText(state.draft, text);
      if (state.phase === "error" && !tooLarge(state.draft)) state.phase = "waiting";
      scheduleSave(state);
      publish();
      setExpanded(true);
      await flush(true);
      if (session.current.phase === "error" || session.current.phase === "conflict") throw new Error("The file was not saved.");
    },
  }));

  const retry = () => {
    const state = session.current;
    if (state.requiresReload || state.phase === "conflict") return;
    if (tooLarge(state.draft)) return;
    state.phase = "waiting";
    state.message = "";
    publish();
    void flush(true).catch(() => {});
  };
  const reload = async () => {
    if (running.current || session.current.reloading || session.current.confirming) return;
    const state = session.current;
    clearTimer();
    // Pause ownership before opening an asynchronous dialog; no pending timer
    // may save a draft while the user decides whether to discard it.
    state.confirming = true;
    publish();
    let confirmed = false;
    try {
      confirmed = state.draft === state.base?.content || await confirmDialog(`Reload ${name} and discard this editor’s draft? Changes already saved to the file are not undone.`, { confirmLabel: "Reload file", cancelLabel: "Keep editing", tone: "danger" });
    } finally {
      state.confirming = false;
    }
    if (!confirmed) {
      publish();
      void flush(true).catch(() => {});
      return;
    }
    state.reloading = true;
    publish();
    try {
      const fresh = await callbacks.current.io.read(state.base ?? file);
      if (fresh.path !== file.path || fresh.provider !== file.provider) throw new Error("Source unavailable");
      if (!instructionFileIsEditable(fresh)) {
        if (fresh.status !== "missing") throw new Error("Source unavailable");
        // Gone from disk. The owner gets this missing descriptor: a creatable
        // file shows Create again; for AGENTS.override.md or .claude/CLAUDE.md
        // its discovery hands the row to the file now in use.
        rememberSupersededRevision(controller, state.base?.revision ?? null);
        state.base = null;
        state.draft = "";
        callbacks.current.onSaved?.(fresh);
      } else {
        if (state.base?.revision !== fresh.revision) rememberSupersededRevision(controller, state.base?.revision ?? null);
        state.base = fresh;
        state.draft = fresh.content ?? "";
        callbacks.current.onSaved?.(fresh);
      }
      state.creating = false;
      state.created = false;
      state.available = true;
      state.phase = "idle";
      state.message = "";
      state.requiresReload = false;
      state.recoveryRequired = false;
      state.saveUncertain = false;
    } catch {
      state.phase = "error";
      state.message = state.requiresReload
        ? "Couldn't reload the file. Your draft is retained and saving stays blocked. Inspect the file and any retained backups, then try Reload again."
        : "Couldn't reload the file. Your draft is retained. Check its path and file access, then try Reload again.";
    } finally {
      state.reloading = false;
      publish();
    }
  };
  const discardDraft = async () => {
    if (running.current || session.current.reloading || session.current.confirming) return;
    const state = session.current;
    clearTimer();
    state.confirming = true;
    publish();
    let confirmed = false;
    try {
      confirmed = await confirmDialog("Discard this editor’s draft? Changes already saved to the file are not undone.", { confirmLabel: "Discard draft", cancelLabel: "Keep editing", tone: "danger" });
    } finally {
      state.confirming = false;
    }
    if (!confirmed) {
      publish();
      void flush(true).catch(() => {});
      return;
    }
    if (state.creating) {
      state.base = null;
      state.creating = false;
      state.draft = "";
    } else {
      state.draft = state.base?.content ?? "";
    }
    if (!state.requiresReload) {
      state.phase = "idle";
      state.message = "";
    }
    publish();
  };
  const copyDraft = () => {
    void navigator.clipboard.writeText(session.current.draft).then(() => setCopied(true)).catch(() => {});
  };

  if (!view.base) {
    if (file.status !== "missing" || !io.create || !instructionFileCreatable(file)) return null;
    return <div className="instruction-file-editor">
      <div className="instruction-file-actions">
        <button type="button" className="secondary-button" disabled={!currentSource || viewOnly} onClick={() => {
          if (!beginCreate()) return;
          setExpanded(true);
          requestAnimationFrame(() => textareaRef.current?.focus());
        }}><FilePlus2 size={12} /> Create {name}</button>
      </div>
    </div>;
  }
  const dirty = Boolean(view.base && view.draft !== view.base.content);
  const failed = view.phase === "error" || view.phase === "conflict";
  const status = view.confirming ? "Waiting for confirmation…"
    : view.reloading ? "Reloading…"
    : view.saving ? (view.creating ? "Creating…" : "Saving…")
    : view.recoveryRequired ? "Recovery required"
    : view.saveUncertain ? "Save outcome unknown · reload required"
    : view.requiresReload ? "Saved · reload required"
    : failed ? "Not saved"
    : dirty ? "Waiting to save…"
    : view.creating ? "Type to create the file"
    : view.phase === "saved" ? <><Check size={14} /> Saved</>
    : viewOnly ? "View only"
    : "";
  const readOnly = view.reloading || view.confirming || view.requiresReload || !currentSource || viewOnly;
  return <div className="instruction-file-editor">
    <div className="instruction-file-actions">
      {!defaultExpanded && <button type="button" className="secondary-button" aria-expanded={expanded} aria-controls={editorId} onClick={() => setExpanded((current) => !current)}><Pencil size={12} /> {expanded ? "Hide" : viewOnly ? "View" : "Edit"}</button>}
      <span className={`instruction-save-status ${failed ? "failed" : ""}`} role="status">{status}</span>
    </div>
    {view.message && <p className="instruction-save-error" role="alert">{view.message}</p>}
    {failed && <div className="instruction-file-actions">
      <button type="button" className="secondary-button" disabled={view.saving || view.reloading || view.confirming || view.requiresReload || view.phase === "conflict" || !currentSource} onClick={retry}><RotateCcw size={12} /> Retry save</button>
      <button type="button" className="secondary-button" disabled={view.saving || view.reloading || view.confirming} onClick={() => { void reload(); }}><RotateCcw size={12} /> Reload from disk</button>
      {dirty && <button type="button" className="secondary-button" disabled={view.confirming} onClick={copyDraft}>{copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy draft</>}</button>}
      {dirty && <button type="button" className="secondary-button" disabled={view.saving || view.reloading || view.confirming} onClick={() => { void discardDraft(); }}>Discard draft</button>}
    </div>}
    {(expanded || defaultExpanded) && visible && <div className="instruction-file-text" id={editorId}>
      <textarea
        ref={textareaRef}
        aria-label={label ? `Edit ${label}` : `Edit ${name}`}
        value={view.draft}
        readOnly={readOnly}
        placeholder={placeholder ?? (view.creating ? `Write the instructions to save in ${name}.` : undefined)}
        onChange={(event) => change(event.target.value)}
        onBlur={() => { void flush(true).catch(() => {}); }}
        rows={rows}
        spellCheck={false}
      />
    </div>}
  </div>;
});

/** Logos and names of the providers that receive a file family. */
export function InstructionFileUsedBy({ providers }: { providers: readonly Provider[] }) {
  return <span className="instruction-used-by">
    <span className="instruction-used-by-label">Used by</span>
    {providers.map((provider) => <span key={provider} className="instruction-used-by-chip"><ProviderLogo provider={provider} size={13} />{PROVIDER_DISPLAY_NAMES[provider]}</span>)}
  </span>;
}

/** An `@name` the way the composer writes a skill (lib/skillMentions.ts).
 * Older app prompts selected skills this way; instruction files don't. */
const SKILL_MENTION = /(?:^|\s)@[a-z0-9][a-z0-9-]{0,63}(?=$|[\s,;:!?)\]]|\.(?:\s|$))/im;

/**
 * One block of text from earlier versions, with ways to keep it in a file or
 * let it go. Shared by Settings and the project instructions popover.
 */
export function LegacyInstructionRow({ block, onAdd, canAdd, onDelete }: {
  block: LegacyInstructionBlock;
  onAdd: (family: InstructionFileFamily, text: string) => Promise<void>;
  canAdd: Record<InstructionFileFamily, boolean>;
  /** Clears the block after its own confirmation. Without it, Delete is not offered. */
  onDelete?: () => Promise<void> | void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; failed?: boolean } | null>(null);
  const previewId = useId();
  const add = async (family: InstructionFileFamily) => {
    setBusy(true);
    setNote(null);
    try {
      await onAdd(family, family === "claude" ? block.claudeText : block.codexText);
      setNote({ text: `Added to ${family === "claude" ? "CLAUDE.md" : "AGENTS.md"}. You can delete this copy now.` });
    } catch {
      setNote({ text: `Couldn't add it to ${family === "claude" ? "CLAUDE.md" : "AGENTS.md"}. Check that file's status above, then try again.`, failed: true });
    } finally {
      setBusy(false);
    }
  };
  return <li className="legacy-instruction-row">
    <div className="legacy-instruction-line">
      <span className="legacy-instruction-name"><strong>{block.label}</strong>{block.detail && <small>{block.detail} · {block.copyText.length.toLocaleString()} characters</small>}</span>
      <button type="button" className="secondary-button" aria-expanded={open} aria-controls={previewId} onClick={() => setOpen((current) => !current)}><Eye size={12} /> {open ? "Hide" : "Show"}</button>
    </div>
    {open && <textarea id={previewId} className="legacy-instruction-preview" aria-label={`${block.label} text`} readOnly rows={6} spellCheck={false} value={block.copyText} />}
    <div className="legacy-instruction-actions">
      <button type="button" className="secondary-button" disabled={busy || !canAdd.claude || !block.claudeText} onClick={() => { void add("claude"); }}><FilePlus2 size={12} /> Add to CLAUDE.md</button>
      <button type="button" className="secondary-button" disabled={busy || !canAdd.codex || !block.codexText} onClick={() => { void add("codex"); }}><FilePlus2 size={12} /> Add to AGENTS.md</button>
      <button type="button" className="secondary-button" onClick={() => {
        void navigator.clipboard.writeText(block.copyText).then(() => setNote({ text: "Copied." })).catch(() => setNote({ text: "Couldn't copy.", failed: true }));
      }}><Copy size={12} /> Copy</button>
      {onDelete && <button type="button" className="secondary-button legacy-instruction-delete" disabled={busy} onClick={() => { void onDelete(); }}><Trash2 size={12} /> Delete</button>}
    </div>
    {SKILL_MENTION.test(block.copyText) && <p className="legacy-instruction-note">
      Skills named with @ in this text aren't turned on from an instruction file. To use one, type @ and pick it in your message.
    </p>}
    {note && <p className={`legacy-instruction-note${note.failed ? " failed" : ""}`} role={note.failed ? "alert" : "status"}>{note.text}</p>}
  </li>;
}

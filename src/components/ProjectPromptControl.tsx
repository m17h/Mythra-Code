import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, FolderOpen, NotebookPen, RotateCcw, Settings } from "lucide-react";
import { usePopoverFade } from "../hooks/usePopoverFade";
import { useModalFocus } from "../hooks/useModalFocus";
import type { ProjectOverrides } from "../types";
import { confirmDialog, useConfirmStore } from "../lib/confirmDialog";
import {
  INSTRUCTION_FAMILY_PROVIDERS,
  instructionFileCreatable,
  instructionFileName,
  instructionFileStatusLabel,
  legacyProjectInstructionBlocks,
  type InstructionFileDescriptor,
  type InstructionFileFamily,
  type LegacyProjectPromptTarget,
  type ProjectInstructionFileIO,
} from "../lib/instructionFiles";
import { effectiveZoom } from "../lib/floatingLayer";
import { InstructionFileEditor, InstructionFileUsedBy, LegacyInstructionRow, retainedInstructionEditorFiles, type InstructionEditorState, type InstructionFileEditorHandle } from "./InstructionFileEditor";
import { PixelWorkingMark } from "./PixelWorkingMark";
import "./project-prompt-profiles.css";

const EMPTY_FILES: InstructionFileDescriptor[] = [];
const fileKey = (file: InstructionFileDescriptor) => `${file.provider}:${file.path}`;
const isLocalFile = (file: InstructionFileDescriptor) => instructionFileName(file) === "CLAUDE.local.md";

function relativeTo(root: string, path: string): string {
  const trimmed = root.replace(/[\\/]+$/, "");
  if (trimmed && (path.startsWith(`${trimmed}/`) || path.startsWith(`${trimmed}\\`))) return path.slice(trimmed.length + 1);
  return path;
}

/**
 * The project instructions popover: the project's own AGENTS.md, CLAUDE.md
 * and CLAUDE.local.md, edited in place. The files are read from disk at the
 * start of every turn, so there is nothing to apply. Reads and writes go
 * through `io`, so the same popover can serve a remote host's project.
 */
export function ProjectPromptControl({
  projectName,
  io,
  legacy,
  onDeleteLegacy,
  onOpenGlobalInstructions,
  openRequest,
  hideTrigger = false,
  align = "start",
  returnFocusTo,
  onStateLabel,
  viewOnlyReason,
  inWorktree = false,
}: {
  projectName: string;
  /** Discovery, reads and writes for this project's files. Keep it stable per project (memoize it). */
  io: ProjectInstructionFileIO;
  /** Retired project prompt text from earlier versions, offered for moving into a file. */
  legacy?: Pick<ProjectOverrides, "systemPrompt" | "systemPromptMode" | "systemPromptProfiles">;
  /** Clears one retired project prompt field. Without it, Delete is not offered. */
  onDeleteLegacy?: (target: LegacyProjectPromptTarget) => void;
  /** Opens Settings → Instructions, for the global files. */
  onOpenGlobalInstructions?: () => void;
  openRequest?: { name: string; nonce: number } | null;
  /** Opened only through `openRequest` (the top bar's thread menu); no toolbar button of its own. */
  hideTrigger?: boolean;
  /** Which edge of the anchor the popover lines up with. */
  align?: "start" | "end";
  /** Where focus goes when the popover closes, if the trigger is hidden. */
  returnFocusTo?: () => HTMLElement | null | undefined;
  /** Reports the current state word ("None", "1 file", "2 files") for the menu that opens it. */
  onStateLabel?: (label: string) => void;
  /** Set when the files can be read but not changed here, saying why. */
  viewOnlyReason?: string;
  /** The files are the active thread's worktree copies (see worktreeProjectInstructionFileIO). */
  inWorktree?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { ref: panelRef, present } = usePopoverFade(open);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [availableHeight, setAvailableHeight] = useState<number>();
  const [availableWidth, setAvailableWidth] = useState<number>();
  const seenOpenRequest = useRef(openRequest?.nonce);

  // ---- Discovery -----------------------------------------------------------
  const ioRef = useRef(io);
  ioRef.current = io;
  const [files, setFiles] = useState<InstructionFileDescriptor[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [discoveryError, setDiscoveryError] = useState("");
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++generation.current;
    setBusy(true);
    setDiscoveryError("");
    try {
      const found = await ioRef.current.discover();
      if (current === generation.current) setFiles(found);
    } catch {
      // Instruction contents can contain private data; never log a raw error.
      if (current === generation.current) setDiscoveryError("Couldn't read this project's instruction files. Refresh to try again.");
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    // A new project (or source) starts from a clean read.
    setFiles(null);
    void refresh();
    return () => { ++generation.current; };
  }, [io.key, refresh]);
  useEffect(() => { if (open) void refresh(); else setDeleted(null); }, [open, refresh]);
  const discovered = files ?? EMPTY_FILES;
  // A reloaded file that was deleted and can't be created here (AGENTS.override.md,
  // .claude/CLAUDE.md): discovery takes its row; one note says so until the next action.
  const [deleted, setDeleted] = useState<InstructionFileDescriptor | null>(null);
  const acceptSaved = useCallback((file: InstructionFileDescriptor) => {
    // A receipt certifies this file; a refresh then settles which file is live
    // (emptying AGENTS.override.md hands over to AGENTS.md).
    setDeleted(file.status === "missing" && !instructionFileCreatable(file) ? file : null);
    setFiles((current) => current?.map((item) => item.provider === file.provider && item.path === file.path ? file : item) ?? current);
    void refresh();
  }, [refresh]);

  // Earlier paths with unresolved drafts keep their editor owner.
  const [retainedFiles, setRetainedFiles] = useState(() => retainedInstructionEditorFiles(io.key));
  useEffect(() => {
    setRetainedFiles((current) => {
      const byKey = new Map(current.map((file) => [fileKey(file), file]));
      for (const file of discovered) byKey.set(fileKey(file), file);
      return [...byKey.values()];
    });
  }, [discovered]);
  const editorFiles = useMemo(() => {
    const byKey = new Map(discovered.map((file) => [fileKey(file), file]));
    for (const file of retainedFiles) if (!byKey.has(fileKey(file))) byKey.set(fileKey(file), file);
    return [...byKey.values()];
  }, [discovered, retainedFiles]);
  const [editorStates, setEditorStates] = useState<Record<string, InstructionEditorState>>({});
  const recordEditorState = useCallback((key: string, value: InstructionEditorState) => {
    if (value.dirty || value.saving) setDeleted(null);
    setEditorStates((current) => {
      const previous = current[key];
      return previous?.dirty === value.dirty && previous.saving === value.saving && previous.failed === value.failed ? current : { ...current, [key]: value };
    });
  }, []);
  const editorRefs = useRef<Partial<Record<InstructionFileFamily, InstructionFileEditorHandle | null>>>({});

  const presentCount = discovered.filter((file) => file.status === "ready").length;
  const stateLabel = files === null ? "" : presentCount === 0 ? "None" : `${presentCount} file${presentCount === 1 ? "" : "s"}`;
  useEffect(() => { onStateLabel?.(stateLabel); }, [onStateLabel, stateLabel]);

  // ---- Popover placement and focus -----------------------------------------
  useLayoutEffect(() => {
    if (!open || !rootRef.current) return;
    const root = rootRef.current;
    const stage = root.closest<HTMLElement>(".remote-stage");
    const update = () => {
      const rect = root.getBoundingClientRect();
      const bounds = stage?.getBoundingClientRect();
      const zoom = effectiveZoom(root);
      const left = bounds?.left ?? 0;
      const right = bounds?.right ?? window.innerWidth;
      const room = align === "end" ? rect.right - left : right - rect.left;
      setAvailableHeight(Math.max(0, ((bounds?.bottom ?? window.innerHeight) - rect.bottom - 8) / zoom - 8));
      setAvailableWidth(Math.max(0, Math.min(460, (room - 16) / zoom)));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(root);
    if (stage) observer.observe(stage);
    const toolbar = root.closest<HTMLElement>(".topbar-right");
    if (toolbar) observer.observe(toolbar);
    window.addEventListener("resize", update);
    return () => { observer.disconnect(); window.removeEventListener("resize", update); };
  }, [align, open]);

  const focusReturnTarget = useCallback(() => {
    if (!hideTrigger) return triggerRef.current;
    return returnFocusTo?.() ?? null;
  }, [hideTrigger, returnFocusTo]);

  // Shared focus contract (B04): focus moves in on open, Tab and Shift+Tab
  // cycle inside, and focus returns to the opener. A popover, so the app
  // behind stays live (a click outside closes it).
  useModalFocus(panelRef, open, { inertOutside: false, returnFocus: focusReturnTarget });

  useEffect(() => {
    if (!openRequest || openRequest.nonce === seenOpenRequest.current) return;
    seenOpenRequest.current = openRequest.nonce;
    setOpen(true);
  }, [openRequest]);

  useEffect(() => {
    if (!open) return;
    // A confirmation opened from inside (reload, discard, delete) is not "outside".
    const confirming = () => useConfirmStore.getState().queue.length > 0;
    const close = (event: PointerEvent) => {
      if (confirming()) return;
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || confirming()) return;
      // Escape closes only this popover — never the app-level stop-turn handler.
      event.stopPropagation();
      setOpen(false);
      focusReturnTarget()?.focus();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape, true);
    };
  }, [focusReturnTarget, open]);

  // ---- Earlier versions ----------------------------------------------------
  const legacyBlocks = useMemo(() => legacyProjectInstructionBlocks(legacy), [legacy]);
  const canAdd = {
    codex: discovered.some((file) => file.provider === "codex"),
    claude: discovered.some((file) => file.provider === "claude" && !isLocalFile(file)),
  };
  const addLegacy = async (family: InstructionFileFamily, text: string) => {
    const editor = editorRefs.current[family];
    if (!editor) throw new Error("No editor for this file.");
    await editor.append(text);
  };

  const rows = editorFiles.map((file) => {
    const key = fileKey(file);
    const currentSource = discovered.some((current) => current.provider === file.provider && current.path === file.path);
    const editorState = editorStates[key];
    const pending = Boolean(editorState?.dirty || editorState?.saving || editorState?.failed);
    const shown = currentSource || pending;
    const name = io.displayName?.(file) ?? relativeTo(io.root, file.path);
    const local = isLocalFile(file);
    const problem = !["ready", "empty", "missing"].includes(file.status);
    const family: InstructionFileFamily = file.provider;
    return <div key={key} className="project-instruction-file" hidden={!shown}>
      <div className="project-instruction-file-head">
        <span className="project-instruction-file-name">
          <strong title={file.path}>{currentSource ? name : `Previous ${name} · draft retained`}</strong>
          <small className={problem ? "failed" : undefined}>{instructionFileStatusLabel(file)}{local ? " · Personal, usually kept out of Git" : ""}</small>
        </span>
        {io.reveal && file.status !== "missing" && <button type="button" className="secondary-button" onClick={() => io.reveal?.(file)}><FolderOpen size={12} /> Show in folder</button>}
      </div>
      <InstructionFileUsedBy providers={INSTRUCTION_FAMILY_PROVIDERS[file.provider].project} />
      <InstructionFileEditor
        ref={currentSource && !local ? (handle) => { editorRefs.current[family] = handle; } : undefined}
        file={file}
        io={io}
        visible={open && shown}
        currentSource={currentSource}
        label={`${projectName} ${name}`}
        rows={8}
        onSaved={acceptSaved}
        onStateChange={(value) => recordEditorState(key, value)}
        viewOnly={Boolean(viewOnlyReason)}
      />
    </div>;
  });

  return (
    <div className={`project-prompt-control ${hideTrigger ? "menu-anchored" : ""} ${align === "end" ? "align-end" : ""}`} ref={rootRef}>
      {!hideTrigger && <button
        ref={triggerRef}
        className={`project-prompt-trigger ${presentCount ? "custom" : ""}`}
        onClick={() => setOpen((value) => !value)}
        aria-label={`Project instructions${stateLabel ? `: ${stateLabel}` : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <NotebookPen size={14} />
        <span>Project instructions</span>
        {stateLabel && <small>{stateLabel}</small>}
        <ChevronDown size={12} />
      </button>}

      {present && (
        <div ref={panelRef} className="project-prompt-popover project-instructions-popover" style={{ opacity: 0, maxHeight: availableHeight, width: availableWidth }} aria-hidden={!open || undefined} inert={!open || undefined} role="dialog" aria-label={`Project instructions for ${projectName}`}>
          <div className="project-instructions-heading">
            <div>
              <strong>Project instructions</strong>
              <small>{inWorktree
                ? `Files in this thread's worktree of ${projectName}, read at the start of every turn`
                : `Files in ${projectName}, read at the start of every turn`}</small>
            </div>
            <button type="button" className="project-instructions-refresh" disabled={busy} aria-label={busy ? "Refreshing files" : "Refresh files"} title="Refresh files" onClick={() => { setDeleted(null); void refresh(); }}>
              {busy ? <PixelWorkingMark /> : <RotateCcw size={12} />}
            </button>
          </div>

          {viewOnlyReason && <p className="project-instructions-note">{viewOnlyReason}</p>}
          {deleted && (() => {
            const shown = discovered.find((file) => file.provider === deleted.provider && file.status !== "missing" && !isLocalFile(file));
            return <p className="project-instructions-note" role="status">{relativeTo(io.root, deleted.path)} was deleted{shown ? `; showing ${relativeTo(io.root, shown.path)}` : ""}.</p>;
          })()}
          {discoveryError && <p className="project-instructions-error" role="alert">{discoveryError}</p>}
          {files === null && !discoveryError && <p className="project-instructions-note" role="status"><PixelWorkingMark /> Looking for instruction files…</p>}
          <div className="project-instructions-files">{rows}</div>
          {files !== null && <p className="project-instructions-note">Cursor reads these files from the project itself.</p>}

          {legacyBlocks.length > 0 && <section className="project-instructions-legacy" aria-label="Project instructions from earlier versions">
            <strong>From earlier versions of Mythra Code</strong>
            <small>These were kept in the app and are no longer sent. Add what you still want to a file, then delete them.</small>
            <ul className="legacy-instruction-list">
              {legacyBlocks.map((block) => <LegacyInstructionRow
                key={block.id}
                block={block}
                canAdd={canAdd}
                onAdd={addLegacy}
                onDelete={onDeleteLegacy ? async () => {
                  if (!await confirmDialog(`Delete “${block.label}” from ${projectName}? It is no longer sent to any model, and this can't be undone.`, { confirmLabel: "Delete", tone: "danger" })) return;
                  onDeleteLegacy(block.target);
                } : undefined}
              />)}
            </ul>
          </section>}

          <div className="project-prompt-actions">
            {onOpenGlobalInstructions && <button
              type="button"
              className="project-prompt-global-link"
              onClick={() => {
                setOpen(false);
                onOpenGlobalInstructions();
              }}
              title="Edit your global CLAUDE.md and AGENTS.md in Settings"
            >
              <Settings size={14} />
              Global instructions…
            </button>}
            <button type="button" className="primary-button" onClick={() => { setOpen(false); focusReturnTarget()?.focus(); }}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}

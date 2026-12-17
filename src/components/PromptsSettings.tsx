import { useCallback, useEffect, useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { BookOpen, Brain, ChevronRight, FolderOpen, Info, NotebookPen, RotateCcw } from "lucide-react";
import { Banner, Button } from "./ui";
import type { AppSettings, PromptProfile } from "../types";
import { confirmDialog } from "../lib/confirmDialog";
import {
  clearLegacyGlobalSetting,
  globalInstructionFileIO,
  INSTRUCTION_FAMILY_PROVIDERS,
  instructionFileName,
  instructionFileStatusLabel,
  legacyGlobalInstructionBlocks,
  type InstructionFileDescriptor,
  type InstructionFileFamily,
  type LegacyInstructionBlock,
} from "../lib/instructionFiles";
import { ProviderLogo } from "./BrandLogos";
import { InfoPopover } from "./InfoPopover";
import { PixelWorkingMark } from "./PixelWorkingMark";
import { InstructionFileEditor, InstructionFileUsedBy, LegacyInstructionRow, retainedInstructionEditorFiles, type InstructionEditorState, type InstructionFileEditorHandle } from "./InstructionFileEditor";
import "./PromptsSettings.css";

const EMPTY_FILES: InstructionFileDescriptor[] = [];
const FAMILIES: ReadonlyArray<{ id: InstructionFileFamily; label: string; file: string }> = [
  { id: "claude", label: "Claude", file: "CLAUDE.md" },
  { id: "codex", label: "Codex", file: "AGENTS.md" },
];
const fileKey = (file: InstructionFileDescriptor) => `${file.provider}:${file.path}`;
const fileExists = (file: InstructionFileDescriptor) => file.status !== "missing" && file.status !== "invalidPath";

/**
 * Settings → Instructions. The global CLAUDE.md and AGENTS.md are the source
 * of truth and are edited in place here; the app keeps no prompt text of its
 * own. Text from earlier versions shows in its own card until it is moved or
 * deleted.
 *
 * The file editors stay mounted (hidden) while Settings is open so a pending
 * draft keeps its owner and flushes when you navigate away.
 */
export function PromptsSettings({
  active,
  visible,
  settings,
  onSettings,
  profiles,
  onProfiles,
  globalInstructionFiles = EMPTY_FILES,
  globalInstructionDiscoveryBusy = false,
  globalInstructionDiscoveryError = "",
  onRefreshGlobalInstructionFiles,
  onGlobalInstructionFileSaved,
  onOpenMemory,
  projectInstructions,
  legacyProjectNames = [],
}: {
  /** The Instructions pane is the one showing. */
  active: boolean;
  /** Settings is open. */
  visible: boolean;
  settings: AppSettings;
  onSettings: Dispatch<SetStateAction<AppSettings>>;
  /** Retired prompt profiles, offered only in the earlier-versions card. */
  profiles: PromptProfile[];
  onProfiles: Dispatch<SetStateAction<PromptProfile[]>>;
  globalInstructionFiles?: InstructionFileDescriptor[];
  globalInstructionDiscoveryBusy?: boolean;
  globalInstructionDiscoveryError?: string;
  onRefreshGlobalInstructionFiles?: () => Promise<void> | void;
  onGlobalInstructionFileSaved?: (file: InstructionFileDescriptor) => void;
  onOpenMemory: () => void;
  /** The open project's instructions editor (top bar … menu), when a project is open. */
  projectInstructions?: { name: string; open: () => void; openKnowledge?: () => void };
  /** Projects that still hold project instructions from earlier versions. */
  legacyProjectNames?: string[];
}) {
  const panelId = useId();
  const tabId = (id: InstructionFileFamily) => `${panelId}-tab-${id}`;
  const [family, setFamily] = useState<InstructionFileFamily>(() => settings.provider === "claude" ? "claude" : "codex");
  const canReveal = useMemo(() => isTauri(), []);

  // Earlier file paths with unresolved drafts keep their editor owner:
  // override discovery can change which file is the live source.
  const [retainedFiles, setRetainedFiles] = useState(() => {
    const files = new Map(retainedInstructionEditorFiles(globalInstructionFileIO.key).map((file) => [fileKey(file), file]));
    for (const file of globalInstructionFiles) files.set(fileKey(file), file);
    return [...files.values()];
  });
  useEffect(() => {
    setRetainedFiles((current) => {
      const files = new Map(current.map((file) => [fileKey(file), file]));
      for (const file of globalInstructionFiles) files.set(fileKey(file), file);
      return [...files.values()];
    });
  }, [globalInstructionFiles]);
  const editorFiles = useMemo(() => {
    const files = new Map(retainedFiles.map((file) => [fileKey(file), file]));
    for (const file of globalInstructionFiles) files.set(fileKey(file), file);
    return [...files.values()];
  }, [globalInstructionFiles, retainedFiles]);
  const [editorStates, setEditorStates] = useState<Record<string, InstructionEditorState>>({});
  const recordEditorState = useCallback((key: string, value: InstructionEditorState) => {
    setEditorStates((current) => {
      const previous = current[key];
      return previous?.dirty === value.dirty && previous.saving === value.saving && previous.failed === value.failed ? current : { ...current, [key]: value };
    });
  }, []);
  const editorRefs = useRef<Partial<Record<InstructionFileFamily, InstructionFileEditorHandle | null>>>({});
  const currentFile = (id: InstructionFileFamily) => globalInstructionFiles.find((file) => file.provider === id);

  const fileRows = editorFiles.map((file) => {
    const key = fileKey(file);
    const currentSource = globalInstructionFiles.some((current) => current.provider === file.provider && current.path === file.path);
    const editorState = editorStates[key];
    const editorPending = Boolean(editorState?.dirty || editorState?.saving || editorState?.failed);
    const shown = active && file.provider === family && (currentSource || editorPending);
    const name = instructionFileName(file);
    const problem = !["ready", "empty", "missing"].includes(file.status);
    return <div key={key} className="prompt-file-row" hidden={!shown}>
      <div className="prompt-file-line">
        <span className="prompt-file-name">
          <strong>{currentSource ? name : `Previous ${name} · draft retained`}</strong>
          <small className="prompt-file-path" title={file.path}>{file.path || "Path unavailable"}</small>
        </span>
        <span className={`prompt-file-status${problem ? " failed" : ""}`}>{instructionFileStatusLabel(file)}</span>
        {canReveal && fileExists(file) && file.path && <button type="button" className="secondary-button" onClick={() => { void revealItemInDir(file.path).catch(() => {}); }}><FolderOpen size={12} /> Show in folder</button>}
      </div>
      <InstructionFileEditor
        ref={currentSource ? (handle) => { editorRefs.current[file.provider] = handle; } : undefined}
        file={file}
        io={globalInstructionFileIO}
        visible={visible && shown}
        currentSource={currentSource}
        defaultExpanded
        label={`global ${name}`}
        placeholder={file.provider === "claude"
          ? "Empty. Add instructions Claude should follow everywhere, for example: Use pnpm. Explain risky changes before making them."
          : "Empty. Add instructions the other providers should follow everywhere, for example: Use pnpm. Explain risky changes before making them."}
        onSaved={onGlobalInstructionFileSaved}
        onStateChange={(value) => recordEditorState(key, value)}
      />
    </div>;
  });
  const familyHasFile = editorFiles.some((file) => file.provider === family);

  const legacyBlocks = useMemo(() => legacyGlobalInstructionBlocks(settings, profiles), [profiles, settings]);
  const canAdd = { claude: Boolean(currentFile("claude")), codex: Boolean(currentFile("codex")) };
  const addLegacy = async (target: InstructionFileFamily, text: string) => {
    const editor = editorRefs.current[target];
    if (!editor) throw new Error("No editor for this file.");
    setFamily(target);
    await editor.append(text);
  };
  const deleteLegacy = async (block: LegacyInstructionBlock) => {
    if (!await confirmDialog(`Delete “${block.label}” from earlier versions? It is no longer sent to any model, and this can't be undone.`, { confirmLabel: "Delete", tone: "danger" })) return;
    if (block.id.startsWith("profile:")) {
      const id = block.id.slice("profile:".length);
      onProfiles((current) => current.filter((profile) => profile.id !== id));
    }
    onSettings((current) => clearLegacyGlobalSetting(current, block.id));
  };

  const summary = (id: InstructionFileFamily) => {
    const file = currentFile(id);
    const name = id === "claude" ? "CLAUDE.md" : "AGENTS.md";
    if (!file) return `${name} · ${globalInstructionDiscoveryBusy ? "Looking…" : "Not found"}`;
    return `${instructionFileName(file)} · ${file.status === "missing" || file.status === "empty" ? "nothing sent" : instructionFileStatusLabel(file)}`;
  };

  return <div className="prompts-settings">
    {/* The file editors render here, mounted even while hidden; see the note above. */}
    <section className="set-group" hidden={!active}>
      <div className="set-group-head prompts-head">
        <h4>Global instruction files</h4>
        {onRefreshGlobalInstructionFiles && <button type="button" className="prompts-icon-button" disabled={globalInstructionDiscoveryBusy} aria-label={globalInstructionDiscoveryBusy ? "Refreshing files" : "Refresh files"} title="Refresh files" onClick={() => { void onRefreshGlobalInstructionFiles(); }}>
          {globalInstructionDiscoveryBusy ? <PixelWorkingMark /> : <RotateCcw size={12} />}
        </button>}
      </div>
      <p className="prompts-caption prompts-intro">These are the same files Claude Code and Codex CLI use, so edits apply in both places.</p>
      <div className="set-card prompts-card">
        <div className="prompts-tabs" role="tablist" aria-label="Instruction file">
          {FAMILIES.map((entry) => <button
            key={entry.id}
            type="button"
            role="tab"
            id={tabId(entry.id)}
            aria-selected={family === entry.id}
            aria-controls={panelId}
            tabIndex={family === entry.id ? 0 : -1}
            className={family === entry.id ? "selected" : ""}
            onClick={() => setFamily(entry.id)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
              event.preventDefault();
              const next = entry.id === "claude" ? "codex" : "claude";
              setFamily(next);
              document.getElementById(tabId(next))?.focus();
            }}
          >
            <ProviderLogo provider={entry.id === "codex" ? "openai" : "claude"} size={13} />
            {entry.label}
            <span className="prompts-tab-file">{(() => { const current = currentFile(entry.id); return current ? instructionFileName(current) : entry.file; })()}</span>
          </button>)}
        </div>
        <div className="prompts-panel" role="tabpanel" id={panelId} aria-labelledby={tabId(family)}>
          <InstructionFileUsedBy providers={INSTRUCTION_FAMILY_PROVIDERS[family].global} />
          <div className="prompts-files">{fileRows}</div>
          {/* One status block: looking, or why there is no file, with the way to try again. */}
          {active && !familyHasFile && globalInstructionDiscoveryBusy && <p className="prompt-file-note" role="status"><PixelWorkingMark /> Looking for your global {family === "claude" ? "CLAUDE.md" : "AGENTS.md"}…</p>}
          {active && !globalInstructionDiscoveryBusy && (globalInstructionDiscoveryError || !familyHasFile) && <Banner tone={globalInstructionDiscoveryError ? "warning" : "info"} className="prompts-discovery-status"
            role={globalInstructionDiscoveryError ? "alert" : "status"}
            action={onRefreshGlobalInstructionFiles ? <Button size="sm" variant="secondary" icon={RotateCcw} onClick={() => { void onRefreshGlobalInstructionFiles(); }}>Try again</Button> : undefined}>
            {globalInstructionDiscoveryError || `Couldn’t find where your global ${family === "claude" ? "CLAUDE.md" : "AGENTS.md"} belongs.`}
          </Banner>}
        </div>
      </div>
    </section>

    {active && <section className="set-group">
      <div className="set-group-head"><h4>What the agent receives</h4>
        <InfoPopover label="How instruction files are read" triggerClassName="prompts-info" trigger={<Info size={14} aria-hidden="true" />}>
          <p className="prompts-info-text">Files are read fresh at the start of every turn, from the project folder or the thread&rsquo;s worktree. Claude gets CLAUDE.md files: the project&rsquo;s CLAUDE.md (or .claude/CLAUDE.md), then CLAUDE.local.md, including any @path imports. OpenAI, Experiential Labs, OpenRouter and LM Studio get AGENTS.md; a non-empty AGENTS.override.md takes its place. Cursor gets the global AGENTS.md and reads project files itself. Chats outside a project get only the global file.</p>
        </InfoPopover>
      </div>
      <div className="set-card prompts-stack">
        <div className="prompts-layer">
          <span className="prompts-layer-name">1. Global file</span>
          <span className="prompts-layer-value">Claude: {summary("claude")}{" · "}Others: {summary("codex")}</span>
        </div>
        <div className="prompts-layer">
          <span className="prompts-layer-name">2. Project files</span>
          {projectInstructions
            ? <button type="button" className="prompts-link" onClick={projectInstructions.open}><NotebookPen size={12} /> Edit {projectInstructions.name}&rsquo;s instruction files <ChevronRight size={12} /></button>
            : <span className="prompts-layer-value">AGENTS.md, CLAUDE.md and CLAUDE.local.md in the project. Open a project to edit them.</span>}
        </div>
        <div className="prompts-layer">
          <span className="prompts-layer-name">3. Project knowledge</span>
          {projectInstructions?.openKnowledge
            ? <button type="button" className="prompts-link" onClick={projectInstructions.openKnowledge}><BookOpen size={12} /> Open {projectInstructions.name}&rsquo;s knowledge <ChevronRight size={12} /></button>
            : <span className="prompts-layer-value">Only notes you’ve chosen to include. Open a project to choose them.</span>}
        </div>
        <div className="prompts-layer">
          <span className="prompts-layer-name">4. Memory</span>
          <button type="button" className="prompts-link" onClick={onOpenMemory}><Brain size={12} /> Learned preferences <ChevronRight size={12} /></button>
        </div>
        <p className="prompts-stack-note">Mythra Code also adds its own guidance for tools and delegation.</p>
      </div>
    </section>}

    {active && (legacyBlocks.length > 0 || legacyProjectNames.length > 0) && <section className="set-group">
      <div className="set-group-head"><h4>Instructions from earlier versions of Mythra Code</h4></div>
      <p className="prompts-caption prompts-intro">Earlier versions kept these in the app. They are no longer sent; add what you still want to a file, then delete them.</p>
      {legacyBlocks.length > 0 && <div className="set-card"><ul className="legacy-instruction-list" aria-label="Instructions from earlier versions">
        {legacyBlocks.map((block) => <LegacyInstructionRow key={block.id} block={block} canAdd={canAdd} onAdd={addLegacy} onDelete={() => deleteLegacy(block)} />)}
      </ul></div>}
      {legacyProjectNames.length > 0 && <p className="prompt-file-note">
        {legacyProjectNames.length === 1 ? `${legacyProjectNames[0]} also has` : `${legacyProjectNames.length} projects also have`} project instructions from earlier versions. Open the project, then its instructions from the top bar&rsquo;s &hellip; menu to review them.
        {projectInstructions && legacyProjectNames.includes(projectInstructions.name) && <> <button type="button" className="prompts-link" onClick={projectInstructions.open}>Open {projectInstructions.name}&rsquo;s instructions <ChevronRight size={12} /></button></>}
      </p>}
    </section>}
  </div>;
}

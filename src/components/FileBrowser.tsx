import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, CircleAlert, Copy, File, FileX2, Folder, FolderOpen, FolderTree, FoldVertical, FolderSearch, MoreHorizontal, Paperclip, X } from "lucide-react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { rpc } from "../lib/codex";
import { friendlyError } from "../lib/errors";
import { highlightLines, languageForPath } from "../lib/syntaxHighlight";
import { isWindowsPlatform, primaryModifierLabel, primaryModifierPressed } from "../lib/platform";
import { basename, isAbsolutePath, joinPath, parentPath, pathSegments, relativeDisplayPath, stripTrailingSeparator } from "../lib/paths";
import { renderSyntaxTokens } from "./SyntaxCode";
import { Button, EmptyState, GitStatusBadge, gitStatusToken, IconButton, Menu, MenuItem, MenuSeparator, SearchField, Skeleton } from "./ui";
import "./FileBrowser.css";

export interface FileResult { root: string; path: string; file_name: string; score: number }
export interface DirectoryEntry { fileName: string; isDirectory: boolean; isFile: boolean }
export interface FilePreview { text: string; truncated: boolean; binary: boolean }

const IGNORED_NAMES = new Set([".git", ".DS_Store", ".next", ".nuxt", ".turbo", "build", "coverage", "dist", "node_modules", "target"]);

function containsIgnoredSegment(relativePath: string): boolean {
  return pathSegments(relativePath).some((segment) => IGNORED_NAMES.has(segment));
}

/** Where the listing comes from. Another machine supplies its own; the default
 * reads this one. */
export interface FileBrowserSource {
  list(path: string): Promise<{ entries: DirectoryEntry[] }>;
  search(query: string, root: string): Promise<{ files: FileResult[] }>;
  preview(root: string, path: string): Promise<FilePreview>;
}
const LOCAL_FILES: FileBrowserSource = {
  list: (path) => rpc<{ entries: DirectoryEntry[] }>("fs/readDirectory", { path }),
  search: (query, root) => rpc<{ files: FileResult[] }>("fuzzyFileSearch", { query, roots: [root], cancellationToken: crypto.randomUUID() }),
  preview: (root, path) => invoke<FilePreview>("preview_project_file", { root, path }),
};

/** Folder state, keyed by absolute path. */
type FolderState = { status: "loading" } | { status: "ready"; entries: DirectoryEntry[] } | { status: "error"; error: string };

type Row =
  | { kind: "entry"; path: string; name: string; directory: boolean; depth: number; dir?: string }
  | { kind: "loading"; path: string; depth: number }
  | { kind: "error"; path: string; depth: number; error: string };

type PreviewState =
  | { status: "loading" }
  | { status: "text"; text: string; truncated: boolean }
  | { status: "binary" }
  | { status: "error"; error: string };

const EXPANDED_KEY = "kiwi.files.expanded:";
const SPLIT_KEY = "kiwi.files.split";
const MAX_REMEMBERED = 300;
/** Folder reads at once: restoring a deep tree (a remote host's especially)
 *  reads in small waves instead of hundreds of parallel requests. */
const MAX_PARALLEL_READS = 6;
/** Longer previews stay plain text: colouring them costs more than it helps. */
const MAX_HIGHLIGHT_CHARS = 60_000;

function readExpanded(root: string): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(EXPANDED_KEY + root) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((value): value is string => typeof value === "string").map((relative) => joinPath(root, relative)) : []);
  } catch { return new Set(); }
}

function writeExpanded(root: string, expanded: Set<string>) {
  try {
    const relative = [...expanded].map((path) => relativeDisplayPath(root, path)).filter((path) => path && !isAbsolutePath(path)).slice(0, MAX_REMEMBERED);
    if (relative.length) localStorage.setItem(EXPANDED_KEY + root, JSON.stringify(relative));
    else localStorage.removeItem(EXPANDED_KEY + root);
  } catch { /* storage full or unavailable: the tree just won't be remembered */ }
}

function readSplit(): number {
  const value = Number(typeof localStorage === "undefined" ? NaN : localStorage.getItem(SPLIT_KEY));
  return Number.isFinite(value) && value >= 20 && value <= 80 ? value : 45;
}

/** Git-style forward-slash path relative to the project, for status lookups. */
function gitKey(root: string, path: string): string {
  return relativeDisplayPath(root, path).replace(/\\/g, "/");
}

/** Indices of `query`'s characters in `text`, matched in order (case-insensitive). */
function fuzzyIndices(text: string, query: string): Set<number> {
  const found = new Set<number>();
  const haystack = text.toLowerCase();
  let from = 0;
  for (const character of query.toLowerCase().replace(/\s+/g, "")) {
    const index = haystack.indexOf(character, from);
    if (index < 0) return new Set();
    found.add(index);
    from = index + 1;
  }
  return found;
}

function Highlighted({ text, offset, marks }: { text: string; offset: number; marks: Set<number> }) {
  if (!marks.size) return <>{text}</>;
  const parts: ReactNode[] = [];
  let run = "";
  let runMarked = false;
  const flush = (key: number) => {
    if (!run) return;
    parts.push(runMarked ? <b key={key}>{run}</b> : run);
    run = "";
  };
  [...text].forEach((character, index) => {
    const marked = marks.has(offset + index);
    if (marked !== runMarked) { flush(index); runMarked = marked; }
    run += character;
  });
  flush(text.length);
  return <>{parts}</>;
}

async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); } catch { /* clipboard refused: nothing to undo */ }
}

/**
 * The Files tool (04 P10): an expandable tree of the project with Git
 * decorations, a fuzzy file finder, and a syntax-highlighted preview in a
 * resizable split below the tree.
 *
 * `gitStatus` maps project-relative, forward-slash paths to a Git status
 * letter (M, A, D, R, ?, …) from the Changes data already in memory; changed
 * folders get a dot. `toolbarHost` portals the search field and menu into
 * the panel's context toolbar; without it the tool renders its own.
 */
export function FileBrowser({ root, onAttach, source = LOCAL_FILES, gitStatus, toolbarHost }: {
  root: string;
  onAttach?: (path: string) => void;
  source?: FileBrowserSource;
  gitStatus?: ReadonlyMap<string, string>;
  toolbarHost?: HTMLElement | null;
}) {
  const normalizedRoot = stripTrailingSeparator(root);
  const local = source === LOCAL_FILES && isTauri();
  const [folders, setFolders] = useState<Record<string, FolderState>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => readExpanded(normalizedRoot));
  const [treeRoot, setTreeRoot] = useState(normalizedRoot);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ root: string; query: string; files: FileResult[] } | null>(null);
  const [searchError, setSearchError] = useState("");
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [showIgnored, setShowIgnored] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const [split, setSplit] = useState(readSplit);
  // Only the newest preview request may publish. Selecting a large file and
  // then a small one used to render the large file's late response under the
  // small file's name.
  const previewRequestRef = useRef(0);
  // Bumped on every project switch, so a folder listing that settles late
  // never lands in the next project's tree.
  const generationRef = useRef(0);
  const requestedRef = useRef(new Set<string>());
  const readingRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const rootIsCurrent = treeRoot === normalizedRoot;
  const searching = Boolean(query.trim());

  useEffect(() => () => { previewRequestRef.current += 1; }, []);

  useEffect(() => {
    generationRef.current += 1;
    requestedRef.current = new Set();
    previewRequestRef.current += 1;
    setFolders({});
    setExpanded(readExpanded(normalizedRoot));
    setTreeRoot(normalizedRoot);
    setSelected(null);
    setPreview(null);
    setQuery("");
    setResults(null);
    setActivePath(null);
  }, [normalizedRoot]);

  const loadFolder = useCallback((path: string) => {
    const generation = generationRef.current;
    requestedRef.current.add(path);
    readingRef.current += 1;
    setFolders((current) => ({ ...current, [path]: { status: "loading" } }));
    void source.list(path)
      .then((value) => {
        if (generationRef.current !== generation) return;
        setFolders((current) => ({ ...current, [path]: { status: "ready", entries: value.entries ?? [] } }));
      })
      .catch((reason) => {
        if (generationRef.current !== generation) return;
        setFolders((current) => ({ ...current, [path]: { status: "error", error: `Couldn’t open this folder. ${friendlyError(reason)}` } }));
      })
      .finally(() => { if (generationRef.current === generation) readingRef.current -= 1; });
  }, [source]);

  // A new source (another machine reconnecting) reads every folder again.
  useEffect(() => {
    generationRef.current += 1;
    requestedRef.current = new Set();
    readingRef.current = 0;
    setFolders({});
  }, [source]);

  const sortEntries = useCallback((entries: DirectoryEntry[]) => entries
    .filter((entry) => showIgnored || !IGNORED_NAMES.has(entry.fileName))
    .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.fileName.localeCompare(b.fileName)), [showIgnored]);

  const changedFolders = useMemo(() => {
    const folders = new Set<string>();
    for (const path of gitStatus?.keys() ?? []) {
      const parts = path.split("/");
      for (let index = 1; index < parts.length; index += 1) folders.add(parts.slice(0, index).join("/"));
    }
    return folders;
  }, [gitStatus]);

  // The visible tree, flattened, plus the folders it still needs to read.
  const { treeRows, needed } = useMemo(() => {
    const rows: Row[] = [];
    const missing: string[] = [];
    if (!rootIsCurrent) return { treeRows: rows, needed: missing };
    const walk = (path: string, depth: number) => {
      const folder = folders[path];
      if (!folder) { missing.push(path); if (depth > 0) rows.push({ kind: "loading", path: `${path}#loading`, depth }); return; }
      if (folder.status === "loading") { if (depth > 0) rows.push({ kind: "loading", path: `${path}#loading`, depth }); return; }
      if (folder.status === "error") { if (depth > 0) rows.push({ kind: "error", path, depth, error: folder.error }); return; }
      for (const entry of sortEntries(folder.entries)) {
        const child = joinPath(path, entry.fileName);
        rows.push({ kind: "entry", path: child, name: entry.fileName, directory: entry.isDirectory, depth });
        if (entry.isDirectory && expanded.has(child)) walk(child, depth + 1);
      }
    };
    walk(normalizedRoot, 0);
    return { treeRows: rows, needed: missing };
  }, [expanded, folders, normalizedRoot, rootIsCurrent, sortEntries]);

  useEffect(() => {
    // Each finished read changes `folders`, so this runs again for the rest.
    for (const path of needed) {
      if (readingRef.current >= MAX_PARALLEL_READS) break;
      if (!requestedRef.current.has(path)) loadFolder(path);
    }
  }, [loadFolder, needed]);

  useEffect(() => { if (rootIsCurrent) writeExpanded(normalizedRoot, expanded); }, [expanded, normalizedRoot, rootIsCurrent]);

  useEffect(() => {
    if (!query.trim()) {
      setResults(null);
      setSearchError("");
      return;
    }
    let active = true;
    const trimmed = query.trim();
    const token = window.setTimeout(() => {
      void source.search(trimmed, normalizedRoot)
        .then((value) => { if (active) { setResults({ root: normalizedRoot, query: trimmed, files: value.files ?? [] }); setSearchError(""); } })
        .catch((reason) => { if (active) { setResults(null); setSearchError(`Couldn’t search this project. ${friendlyError(reason)}`); } });
    }, 120);
    return () => { active = false; window.clearTimeout(token); };
  }, [normalizedRoot, query, searchAttempt, source]);

  const searchRows = useMemo<Row[]>(() => {
    // Search results carry their own root, so the last ones stay valid and
    // stay visible through the debounce instead of flashing an empty list.
    if (!rootIsCurrent || results?.root !== normalizedRoot) return [];
    return results.files
      .filter((entry) => showIgnored || !containsIgnoredSegment(entry.path))
      .slice(0, 150)
      .map((entry) => {
        const path = isAbsolutePath(entry.path) ? entry.path : joinPath(entry.root, entry.path);
        const relative = relativeDisplayPath(normalizedRoot, path) || entry.file_name;
        const name = basename(relative) || entry.file_name;
        const dir = relative.slice(0, Math.max(0, relative.length - name.length)).replace(/[\\/]+$/, "");
        return { kind: "entry" as const, path, name, directory: false, depth: 0, dir };
      });
  }, [normalizedRoot, results, rootIsCurrent, showIgnored]);

  const rows = searching ? searchRows : treeRows;
  const entryRows = rows.filter((row): row is Extract<Row, { kind: "entry" }> => row.kind === "entry");
  const rovingPath = entryRows.some((row) => row.path === activePath) ? activePath
    : entryRows.some((row) => row.path === selected) ? selected : entryRows[0]?.path ?? null;
  const rootState = folders[normalizedRoot];

  const focusRow = useCallback((path: string | null | undefined) => {
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-file-row]") ?? [])].find((node) => node.dataset.fileRow === path);
    if (row) { setActivePath(path ?? null); row.focus(); } else searchRef.current?.focus();
  }, []);

  const toggleFolder = (path: string, open?: boolean) => {
    setExpanded((current) => {
      const next = new Set(current);
      const willOpen = open ?? !next.has(path);
      if (willOpen === next.has(path)) return current;
      if (willOpen) next.add(path); else next.delete(path);
      return next;
    });
  };

  const openFile = async (path: string) => {
    const request = ++previewRequestRef.current;
    setSelected(path);
    setPreview({ status: "loading" });
    try {
      const value = await source.preview(normalizedRoot, path);
      if (previewRequestRef.current !== request) return;
      setPreview(value.binary ? { status: "binary" } : { status: "text", text: value.text, truncated: value.truncated });
    } catch (reason) {
      if (previewRequestRef.current !== request) return;
      setPreview({ status: "error", error: `Couldn’t preview this file. ${friendlyError(reason)}` });
    }
  };

  const closePreview = () => {
    const path = selected;
    previewRequestRef.current += 1;
    setSelected(null);
    setPreview(null);
    focusRow(path);
  };

  const activate = (row: Extract<Row, { kind: "entry" }>) => {
    setActivePath(row.path);
    if (row.directory) toggleFolder(row.path);
    else void openFile(row.path);
  };

  const onListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== document.activeElement || !(event.target as HTMLElement).dataset.fileRow) return;
    const index = entryRows.findIndex((row) => row.path === (event.target as HTMLElement).dataset.fileRow);
    const row = entryRows[index];
    if (!row) return;
    let next = -1;
    if (event.key === "ArrowDown") next = Math.min(entryRows.length - 1, index + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = entryRows.length - 1;
    else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(row); return; }
    else if ((event.key === "F10" && event.shiftKey) || event.key === "ContextMenu") { event.preventDefault(); setMenuPath(row.path); return; }
    else if (event.key === "ArrowRight" && row.directory && !searching) {
      event.preventDefault();
      if (!expanded.has(row.path)) toggleFolder(row.path, true);
      else if (entryRows[index + 1]?.depth === row.depth + 1) focusRow(entryRows[index + 1].path);
      return;
    } else if (event.key === "ArrowLeft" && !searching) {
      event.preventDefault();
      if (row.directory && expanded.has(row.path)) toggleFolder(row.path, false);
      else {
        const parent = parentPath(row.path);
        if (parent && parent !== normalizedRoot) focusRow(parent);
      }
      return;
    }
    if (next < 0) return;
    event.preventDefault();
    focusRow(entryRows[next]?.path);
  };

  // Folding a folder that holds the focused row would strand focus on a
  // removed node; move it to the folder instead.
  useEffect(() => {
    const list = listRef.current;
    if (!list || !activePath || !list.contains(document.activeElement) || entryRows.some((row) => row.path === activePath)) return;
    const ancestor = entryRows.filter((row) => activePath.startsWith(`${row.path}/`) || activePath.startsWith(`${row.path}\\`)).pop();
    if (ancestor) focusRow(ancestor.path);
  }, [activePath, entryRows, focusRow]);

  const onRootKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (primaryModifierPressed(event.nativeEvent) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "p") {
      event.preventDefault();
      event.stopPropagation();
      searchRef.current?.focus();
      searchRef.current?.select();
    }
  };

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && entryRows.length) { event.preventDefault(); focusRow(entryRows[0].path); }
    else if (event.key === "Enter" && searching && entryRows[0]) { event.preventDefault(); void openFile(entryRows[0].path); setActivePath(entryRows[0].path); }
  };

  const collapseAll = () => setExpanded(new Set());
  const retryFolder = (path: string) => loadFolder(path);

  // ---- Split between the tree and the preview ----
  const setSplitClamped = (value: number) => {
    const next = Math.round(Math.min(80, Math.max(20, value)));
    setSplit(next);
    try { localStorage.setItem(SPLIT_KEY, String(next)); } catch { /* not remembered */ }
  };
  const onSplitPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const body = bodyRef.current;
    if (!body || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const rect = body.getBoundingClientRect();
    const move = (moveEvent: PointerEvent) => setSplitClamped(((moveEvent.clientY - rect.top) / rect.height) * 100);
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };
  const onSplitKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowUp") { event.preventDefault(); setSplitClamped(split - 5); }
    else if (event.key === "ArrowDown") { event.preventDefault(); setSplitClamped(split + 5); }
    else if (event.key === "Home") { event.preventDefault(); setSplitClamped(20); }
    else if (event.key === "End") { event.preventDefault(); setSplitClamped(80); }
  };

  const revealLabel = isWindowsPlatform() ? "Reveal in Explorer" : "Reveal in Finder";
  const rowMenuItems = (row: Extract<Row, { kind: "entry" }>) => <>
    {!row.directory && onAttach && <MenuItem icon={Paperclip} onSelect={() => onAttach(row.path)}>Attach to message</MenuItem>}
    {!row.directory && <MenuItem icon={File} onSelect={() => { setActivePath(row.path); void openFile(row.path); }}>Preview</MenuItem>}
    {local && <MenuItem icon={FolderOpen} onSelect={() => void revealItemInDir(row.path).catch(() => {})}>{revealLabel}</MenuItem>}
    {(onAttach || local || !row.directory) && <MenuSeparator />}
    {!isAbsolutePath(relativeDisplayPath(normalizedRoot, row.path)) && <MenuItem icon={Copy} onSelect={() => void copyText(relativeDisplayPath(normalizedRoot, row.path))}>Copy relative path</MenuItem>}
    <MenuItem icon={Copy} onSelect={() => void copyText(row.path)}>Copy path</MenuItem>
  </>;

  const modifier = primaryModifierLabel();
  const toolbar = (
    <>
      <SearchField
        className="files-search"
        value={query}
        onChange={setQuery}
        placeholder="Go to file…"
        label="Go to file"
        hint={`${modifier}P`}
        inputRef={searchRef}
        onKeyDown={onSearchKeyDown}
      />
      <Menu label="Files options" align="end" trigger={(props) => <IconButton {...props} label="Files options" icon={MoreHorizontal} size="sm" />}>
        <MenuItem checked={showIgnored} onSelect={() => setShowIgnored((show) => !show)} description="node_modules, build output and other generated folders">Show ignored and generated files</MenuItem>
        <MenuItem icon={FoldVertical} disabled={!expanded.size} reason="No folders are open" onSelect={collapseAll}>Collapse all folders</MenuItem>
        <MenuSeparator />
        {local && <MenuItem icon={FolderOpen} onSelect={() => void revealItemInDir(normalizedRoot).catch(() => {})}>{isWindowsPlatform() ? "Open project in Explorer" : "Open project in Finder"}</MenuItem>}
        <MenuItem icon={Copy} onSelect={() => void copyText(normalizedRoot)}>Copy project path</MenuItem>
      </Menu>
    </>
  );

  const previewOpen = rootIsCurrent && Boolean(selected);
  const previewRelative = selected ? relativeDisplayPath(normalizedRoot, selected) : "";
  const previewName = selected ? basename(selected) : "";
  const previewDir = previewRelative.slice(0, Math.max(0, previewRelative.length - previewName.length)).replace(/[\\/]+$/, "");

  let listBody: ReactNode;
  if (!rootIsCurrent) listBody = null;
  else if (searching) {
    if (searchError) listBody = <InlineError text={searchError} onRetry={() => { setSearchError(""); setSearchAttempt((attempt) => attempt + 1); }} />;
    else if (!results) listBody = <Skeleton className="files-skeleton" lines={5} label="Searching" />;
    else if (!entryRows.length) listBody = <EmptyState size="md" role="status" icon={FolderSearch} title="No matching files" text={showIgnored ? "Try fewer or different letters." : "Try fewer letters, or show ignored files from the ··· menu."} />;
  } else if (!rootState || rootState.status === "loading") listBody = <Skeleton className="files-skeleton" lines={6} label="Loading files" />;
  else if (rootState.status === "error") listBody = <InlineError text={rootState.error} onRetry={() => retryFolder(normalizedRoot)} />;
  else if (!entryRows.length) listBody = <EmptyState size="md" icon={FolderTree} title="This folder is empty" text={showIgnored ? "Files you add to the project appear here." : "Files you add appear here. Ignored and generated files are hidden."} />;

  return (
    <div className="files-tool" onKeyDown={onRootKeyDown}>
      {toolbarHost ? createPortal(toolbar, toolbarHost) : <div className="tool-toolbar files-toolbar" role="toolbar" aria-label="Files">{toolbar}</div>}
      <div className={`files-body${previewOpen ? " has-preview" : ""}`} ref={bodyRef} style={previewOpen ? { gridTemplateRows: `minmax(64px, ${split}fr) 6px minmax(96px, ${100 - split}fr)` } : undefined}>
        <div
          className="files-tree"
          ref={listRef}
          role={searching ? "listbox" : "tree"}
          aria-label={searching ? "Matching files" : "Project files"}
          onKeyDown={onListKeyDown}
        >
          {listBody}
          {!listBody && rows.map((row) => {
            if (row.kind === "loading") return <div key={row.path} className="files-row files-row-note" style={{ paddingLeft: 8 + row.depth * 12 + 16 }} aria-hidden="true"><span className="files-row-bar" /></div>;
            if (row.kind === "error") return <div key={`${row.path}#error`} className="files-row files-row-note is-error" style={{ paddingLeft: 8 + row.depth * 12 + 16 }} role="presentation"><CircleAlert size={13} aria-hidden="true" /><span title={row.error}>Couldn’t open this folder</span><Button variant="link" size="sm" onClick={() => retryFolder(row.path)}>Try again</Button></div>;
            const key = gitKey(normalizedRoot, row.path);
            const status = row.directory ? undefined : gitStatus?.get(key);
            const folderChanged = row.directory && changedFolders.has(key);
            const open = row.directory && expanded.has(row.path);
            const Glyph = row.directory ? (open ? FolderOpen : Folder) : File;
            const relative = searching ? `${row.dir ? `${row.dir}/` : ""}${row.name}` : row.name;
            const marks = searching && results ? fuzzyIndices(relative, results.query) : new Set<number>();
            return (
              <div
                key={row.path}
                data-file-row={row.path}
                className={`files-row${selected === row.path ? " is-selected" : ""}${menuPath === row.path ? " is-menu-open" : ""}`}
                role={searching ? "option" : "treeitem"}
                aria-level={searching ? undefined : row.depth + 1}
                aria-expanded={row.directory && !searching ? open : undefined}
                aria-selected={selected === row.path}
                tabIndex={row.path === rovingPath ? 0 : -1}
                title={relativeDisplayPath(normalizedRoot, row.path) || row.path}
                // Changed files take their Git colour, as in the Changes list (04 P10).
                data-git={status ? "" : undefined}
                style={status ? { paddingLeft: 8 + row.depth * 12, ["--files-git" as string]: `var(${gitStatusToken(status)})` } : { paddingLeft: 8 + row.depth * 12 }}
                onFocus={() => setActivePath(row.path)}
                onClick={() => activate(row)}
                onContextMenu={(event) => { event.preventDefault(); setActivePath(row.path); setMenuPath(row.path); }}
              >
                <span className="files-row-chevron" aria-hidden="true">{row.directory && !searching ? (open ? <ChevronDown size={12} /> : <ChevronRight size={12} />) : null}</span>
                <Glyph className="files-row-icon" size={14} aria-hidden="true" />
                <span className="files-row-name">
                  <Highlighted text={row.name} offset={relative.length - row.name.length} marks={marks} />
                  {searching && row.dir && <span className="files-row-dir">{row.dir}</span>}
                </span>
                {status ? <GitStatusBadge status={status} /> : folderChanged ? <span className="files-row-dot" role="img" aria-label="Contains changes" title="Contains changes" /> : null}
                <span className="files-row-menu" onClick={(event) => event.stopPropagation()}>
                  <Menu
                    label={`${row.name} actions`}
                    align="end"
                    open={menuPath === row.path}
                    onOpenChange={(next) => { setMenuPath(next ? row.path : null); if (!next) window.requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) focusRow(row.path); }); }}
                    trigger={(props) => <IconButton {...props} label={`More actions for ${row.name}`} icon={MoreHorizontal} size="sm" tabIndex={-1} tooltip={false} />}
                  >
                    {rowMenuItems(row)}
                  </Menu>
                </span>
              </div>
            );
          })}
        </div>
        {previewOpen && selected && <>
          <div
            className="files-split"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize preview"
            aria-valuemin={20}
            aria-valuemax={80}
            aria-valuenow={split}
            tabIndex={0}
            onPointerDown={onSplitPointerDown}
            onKeyDown={onSplitKeyDown}
            onDoubleClick={() => setSplitClamped(45)}
          />
          <div className="files-preview" role="region" aria-label={`Preview of ${previewName}`} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); closePreview(); } }}>
            <div className="files-preview-bar">
              <span className="files-preview-path" title={selected}><span className="files-preview-name">{previewName}</span>{previewDir && <span className="files-row-dir">{previewDir}</span>}</span>
              {onAttach && <Button variant="ghost" size="sm" icon={Paperclip} onClick={() => onAttach(selected)} aria-label={`Attach ${previewName} to message`}>Attach</Button>}
              {local && <IconButton label={revealLabel} icon={FolderOpen} size="sm" onClick={() => void revealItemInDir(selected).catch(() => {})} />}
              <IconButton label="Close preview" shortcut="Esc" icon={X} size="sm" onClick={closePreview} />
            </div>
            <FilePreviewBody
              state={preview}
              path={selected}
              onRetry={() => void openFile(selected)}
              onReveal={local ? () => void revealItemInDir(selected).catch(() => {}) : undefined}
              revealLabel={revealLabel}
            />
          </div>
        </>}
      </div>
    </div>
  );
}

function InlineError({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="files-error" role="alert">
      <CircleAlert size={13} aria-hidden="true" />
      <span>{text}</span>
      <Button variant="link" size="sm" onClick={onRetry}>Try again</Button>
    </div>
  );
}

const FilePreviewBody = memo(function FilePreviewBody({ state, path, onRetry, onReveal, revealLabel }: {
  state: PreviewState | null;
  path: string;
  onRetry: () => void;
  onReveal?: () => void;
  revealLabel: string;
}) {
  const lines = useMemo(() => state?.status === "text" ? state.text.replace(/\n$/, "").split("\n") : [], [state]);
  const code = useMemo(() => {
    if (state?.status !== "text") return null;
    const language = state.text.length > MAX_HIGHLIGHT_CHARS ? null : languageForPath(path);
    if (!language) return state.text.replace(/\n$/, "");
    const tokens = highlightLines(lines, language);
    const nodes: ReactNode[] = [];
    lines.forEach((_, index) => {
      nodes.push(...renderSyntaxTokens(tokens[index], index));
      if (index < lines.length - 1) nodes.push("\n");
    });
    return nodes;
  }, [lines, path, state]);
  const gutter = useMemo(() => lines.map((_, index) => index + 1).join("\n"), [lines]);

  if (!state || state.status === "loading") return <div className="files-preview-state"><Skeleton lines={8} label="Loading preview" /></div>;
  if (state.status === "error") return <div className="files-preview-state"><InlineError text={state.error} onRetry={onRetry} /></div>;
  if (state.status === "binary") {
    return (
      <div className="files-preview-state">
        <EmptyState size="md" icon={FileX2} title="Binary file" text="This file can’t be shown as text." action={onReveal ? { label: revealLabel, onClick: onReveal } : undefined} />
      </div>
    );
  }
  return (
    <div className="files-code" tabIndex={0} aria-label={`Contents of ${basename(path)}`}>
      <pre className="files-code-gutter" aria-hidden="true">{gutter}</pre>
      <pre className="files-code-text"><code>{code}</code></pre>
      {state.truncated && <p className="files-code-note">The preview shows the first 250 KB of this file.</p>}
    </div>
  );
});

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Eye, EyeOff, File, Folder, Home, Paperclip, Search, X } from "lucide-react";
import { PixelWorkingMark } from "./PixelWorkingMark";
import { invoke } from "@tauri-apps/api/core";
import { rpc } from "../lib/codex";
import { friendlyError } from "../lib/errors";
import {
  basename,
  isAbsolutePath,
  joinPath,
  parentPath,
  pathSegments,
  relativeDisplayPath,
  stripTrailingSeparator,
} from "../lib/paths";

export interface FileResult { root: string; path: string; file_name: string; score: number }
export interface DirectoryEntry { fileName: string; isDirectory: boolean; isFile: boolean }
export interface FilePreview { text: string; truncated: boolean; binary: boolean }
interface DirectoryListing { root: string; path: string; entries: DirectoryEntry[] }
interface SearchListing { root: string; files: FileResult[] }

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

export function FileBrowser({ root, onAttach, source = LOCAL_FILES }: { root: string; onAttach?: (path: string) => void; source?: FileBrowserSource }) {
  const normalizedRoot = stripTrailingSeparator(root);
  const [currentDirectory, setCurrentDirectory] = useState(normalizedRoot);
  const [directoryRoot, setDirectoryRoot] = useState(normalizedRoot);
  const [query, setQuery] = useState("");
  const [directory, setDirectory] = useState<DirectoryListing | null>(null);
  const [results, setResults] = useState<SearchListing | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState("");
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [directoryError, setDirectoryError] = useState("");
  const [showIgnored, setShowIgnored] = useState(false);
  // Only the newest preview request may publish. Selecting a large file and
  // then a small one used to render the large file's late response under the
  // small file's name.
  const previewRequestRef = useRef(0);
  // One tab stop for the whole list (arrow keys move within it), and focus
  // that lands back on the right row after opening a folder or closing a preview.
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [activePath, setActivePath] = useState<string | null>(null);
  const directoryFocus = useRef<{ path: string; preferredRow?: string } | null>(null);
  const focusRow = useCallback((path: string | null | undefined) => {
    const row = [...(listRef.current?.querySelectorAll<HTMLButtonElement>("[data-file-row]") ?? [])].find((node) => node.dataset.fileRow === path);
    (row ?? searchRef.current)?.focus();
  }, []);
  const rootIsCurrent = directoryRoot === normalizedRoot;
  const loading = query.trim() ? searchLoading : directoryLoading;

  useEffect(() => () => { previewRequestRef.current += 1; }, []);

  useEffect(() => {
    directoryFocus.current = null;
    setCurrentDirectory(normalizedRoot);
    setDirectoryRoot(normalizedRoot);
    setDirectory(null);
    setSelected(null);
    setPreview("");
    setQuery("");
    previewRequestRef.current += 1;
    setPreviewLoading(false);
  }, [normalizedRoot]);

  useEffect(() => {
    // A project switch resets navigation in the preceding effect. Wait for
    // that state before dispatching, so the old folder is never read for the
    // new project. Root identity also reloads a folder that becomes the root.
    if (directoryRoot !== normalizedRoot) return;
    let active = true;
    setDirectoryLoading(true);
    setDirectoryError("");
    void source.list(currentDirectory)
      .then((value) => {
        if (!active) return;
        setDirectory({ root: normalizedRoot, path: currentDirectory, entries: value.entries ?? [] });
      })
      .catch((reason) => {
        if (!active) return;
        setDirectory(null);
        setDirectoryError(`Couldn’t open this folder. ${friendlyError(reason)}`);
      })
      .finally(() => { if (active) setDirectoryLoading(false); });
    return () => { active = false; };
  // `entries` is derived below and is not read by this directory request;
  // Babel's TypeScript parser currently reports it as a false dependency.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentDirectory, directoryRoot, normalizedRoot, source]);

  useEffect(() => {
    if (!query.trim()) {
      setResults(null);
      setSearchLoading(false);
      return;
    }
    let active = true;
    const token = window.setTimeout(() => {
      setSearchLoading(true);
      void source.search(query.trim(), normalizedRoot).then((value) => { if (active) setResults({ root: normalizedRoot, files: value.files ?? [] }); })
        .catch(() => { if (active) setResults(null); })
        .finally(() => { if (active) setSearchLoading(false); });
    }, 120);
    return () => { active = false; window.clearTimeout(token); };
  }, [normalizedRoot, query, source]);

  const entries = useMemo(() => {
    // An async result can settle between navigation and its effect cleanup.
    // Keep the project/folder that owns it, rather than remapping old entries
    // into a different folder or exposing the previous project's attachments.
    // Search results carry their own root, so the last ones stay valid and
    // stay visible through the debounce instead of flashing an empty result.
    if (!rootIsCurrent) return [];
    if (query.trim()) {
      return (results?.root === normalizedRoot ? results.files : [])
        .filter((entry) => showIgnored || !containsIgnoredSegment(entry.path))
        .slice(0, 150)
        .map((entry) => ({
          path: isAbsolutePath(entry.path) ? entry.path : joinPath(entry.root, entry.path),
          name: entry.path || entry.file_name,
          directory: false,
        }));
    }
    return (directory?.root === normalizedRoot && directory.path === currentDirectory ? directory.entries : [])
      .filter((entry) => showIgnored || !IGNORED_NAMES.has(entry.fileName))
      .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.fileName.localeCompare(b.fileName))
      .map((entry) => ({ path: joinPath(currentDirectory, entry.fileName), name: entry.fileName, directory: entry.isDirectory }));
  }, [currentDirectory, directory, normalizedRoot, query, results, rootIsCurrent, showIgnored]);

  const rovingPath = entries.some((entry) => entry.path === activePath) ? activePath
    : entries.some((entry) => entry.path === selected) ? selected : entries[0]?.path ?? null;
  useEffect(() => {
    const pending = directoryFocus.current;
    if (!pending || pending.path !== currentDirectory || !rootIsCurrent || (directory?.path !== currentDirectory && !directoryError)) return;
    directoryFocus.current = null;
    if (document.activeElement !== listRef.current) return;
    const preferred = entries.find((entry) => entry.path === pending.preferredRow);
    focusRow((preferred ?? entries[0])?.path);
  }, [currentDirectory, directory, directoryError, entries, focusRow, rootIsCurrent]);
  const closePreview = () => {
    const path = selected;
    previewRequestRef.current += 1;
    setSelected(null);
    setPreview("");
    setPreviewLoading(false);
    focusRow(path);
  };
  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-file-row]")];
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const entry = entries[index];
    let next = -1;
    if (event.key === "ArrowDown") next = Math.min(rows.length - 1, index + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = rows.length - 1;
    else if (event.key === "ArrowRight" && entry?.directory) { event.preventDefault(); navigate(entry.path, {}); return; }
    else if ((event.key === "ArrowLeft" || event.key === "Backspace") && !query.trim() && currentDirectory !== normalizedRoot) {
      event.preventDefault();
      navigate(parentPath(currentDirectory) ?? normalizedRoot, { preferredRow: currentDirectory });
      return;
    }
    if (next < 0) return;
    event.preventDefault();
    setActivePath(entries[next]?.path ?? null);
    rows[next].focus();
  };
  const relativeDirectory = relativeDisplayPath(normalizedRoot, currentDirectory);
  const breadcrumbParts = rootIsCurrent ? pathSegments(relativeDirectory) : [];

  const navigate = (path: string, focus?: { preferredRow?: string }) => {
    directoryFocus.current = focus ? { path, preferredRow: focus.preferredRow } : null;
    if (focus) listRef.current?.focus({ preventScroll: true });
    // Entries belong to the folder that returned them. Clear them in the same
    // update as navigation so they cannot be remapped into the next folder.
    // The current breadcrumb also leaves search/preview mode. Reuse its
    // listing because setting the same path does not trigger another read.
    if (path !== currentDirectory) {
      setDirectory(null);
      setDirectoryError("");
    }
    setCurrentDirectory(path);
    setSelected(null);
    setPreview("");
    setQuery("");
    previewRequestRef.current += 1;
    setPreviewLoading(false);
  };

  const openFile = async (path: string) => {
    const request = ++previewRequestRef.current;
    setSelected(path);
    setPreview("");
    setPreviewLoading(true);
    try {
      const value = await source.preview(normalizedRoot, path);
      if (previewRequestRef.current !== request) return;
      setPreview(value.binary ? "This file is binary or cannot be previewed as UTF-8 text."
        : `${value.text}${value.truncated ? "\n\n… Preview truncated at 250,000 bytes." : ""}`);
    } catch (reason) {
      if (previewRequestRef.current !== request) return;
      setPreview(`Couldn’t preview this file. ${friendlyError(reason)}`);
    } finally {
      // The loading indicator belongs to the newest selection only; a slow
      // earlier response must not clear it while the current file is loading.
      if (previewRequestRef.current === request) setPreviewLoading(false);
    }
  };

  const goUp = () => {
    if (!rootIsCurrent || currentDirectory === normalizedRoot) return;
    navigate(parentPath(currentDirectory) ?? normalizedRoot);
  };

  return (
    <div className="file-browser">
      <div className="file-browser-toolbar">
        <button className="file-nav-button" onClick={goUp} disabled={!rootIsCurrent || currentDirectory === normalizedRoot} aria-label="Go to parent folder"><ArrowLeft size={14} /></button>
        <nav className="file-breadcrumbs" aria-label="Current project folder">
          <button onClick={() => navigate(normalizedRoot)} title={normalizedRoot}><Home size={12} /><span>{basename(normalizedRoot)}</span></button>
          {breadcrumbParts.map((part, index) => {
            const path = breadcrumbParts.slice(0, index + 1).reduce(joinPath, normalizedRoot);
            return <span key={path}><ChevronRight size={12} /><button onClick={() => navigate(path)}>{part}</button></span>;
          })}
        </nav>
        <button className={`file-nav-button ${showIgnored ? "active" : ""}`} onClick={() => setShowIgnored((show) => !show)} aria-pressed={showIgnored} aria-label={showIgnored ? "Hide generated and ignored folders" : "Show generated and ignored folders"} title={showIgnored ? "Hide generated folders" : "Show generated folders"}>{showIgnored ? <EyeOff size={14} /> : <Eye size={14} />}</button>
      </div>
      <label className="file-search"><Search size={14} /><input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search the whole project…" />{loading || previewLoading ? <PixelWorkingMark size="md" /> : query && <button onClick={() => setQuery("")} aria-label="Clear file search"><X size={12} /></button>}</label>
      {/* The preview pane only takes room once there is a file to show. */}
      <div className={`file-browser-body${rootIsCurrent && selected ? " has-preview" : ""}`}>
        <div className="file-results" ref={listRef} tabIndex={-1} role="group" aria-label={query ? "Project search results" : "Folder contents"} onKeyDown={onListKeyDown}>
          {entries.map((entry) => <button key={entry.path} data-file-row={entry.path} tabIndex={entry.path === rovingPath ? 0 : -1} aria-current={selected === entry.path ? "true" : undefined} className={selected === entry.path ? "selected" : ""} onFocus={() => setActivePath(entry.path)} onClick={(event) => { if (entry.directory) navigate(entry.path, event.detail === 0 ? {} : undefined); else void openFile(entry.path); }} title={entry.path}>{entry.directory ? <Folder size={14} /> : <File size={14} />}<span>{entry.name}</span>{entry.directory && <ChevronRight size={12} />}</button>)}
          {!entries.length && !loading && <span className="file-empty">{directoryError || (query ? "No matching files" : "This folder is empty")}</span>}
        </div>
        {rootIsCurrent && selected && (
          <div className="file-preview" role="region" aria-label={`Preview of ${basename(selected)}`} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); closePreview(); } }}>
            <div className="file-preview-bar">
              <span title={selected}>{relativeDisplayPath(normalizedRoot, selected)}</span>
              {onAttach && <button onClick={() => onAttach(selected)} aria-label={`Attach ${basename(selected)}`}><Paperclip size={12} aria-hidden="true" /> Attach</button>}
              <button className="file-preview-close" onClick={closePreview} aria-label="Close preview" title="Close preview (Esc)"><X size={12} aria-hidden="true" /></button>
            </div>
            <pre tabIndex={0} aria-label={`Contents of ${basename(selected)}`}>{previewLoading ? "Loading preview…" : preview}</pre>
          </div>
        )}
      </div>
    </div>
  );
}

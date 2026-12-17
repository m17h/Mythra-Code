import { useEffect, useId, useRef, useState } from "react";
import { Search } from "lucide-react";
import { isMacPlatform } from "../lib/platform";
import { shortcutSearchText, SHORTCUTS, splitIntoColumns, type ShortcutDefinition } from "../lib/shortcuts";
import { matchesSearch, searchWords } from "../lib/searchMatch";
import { STUDIO_SHORTCUT_DESTINATIONS, type StudioDestination } from "../lib/studioTabs";
import { Dialog, Kbd } from "./ui";

/** Rail names, kept here so the sheet does not load the Tools panel bundle.
 * 3 and 4 open a section inside Changes and Git, so their names say where. */
const TAB_NAMES: Record<StudioDestination, string> = {
  changes: "Changes", git: "Git", checkpoints: "Checkpoints (in Changes)", worktrees: "Worktree (in Git)", files: "Files",
  terminal: "Terminal", actions: "Actions", agents: "Sub-agents", usage: "Usage", skills: "Skills & MCP",
};

/** Fixed keys that belong to a surface rather than the app-level layer. */
const LOCAL_KEYS: Array<Pick<ShortcutDefinition, "keys" | "label" | "group" | "note" | "alias">> = [
  { keys: ["Enter"], label: "Send message", group: "Composer" },
  { keys: ["Shift", "Enter"], label: "New line", group: "Composer" },
  { keys: ["@"], label: "Mention a file or skill", group: "Composer" },
  { keys: ["↑↓"], label: "Move between sidebar threads", group: "Threads", note: "With a row focused · Home and End jump" },
  { keys: ["→"], label: "Move to the row's menu button", group: "Threads", note: "In the sidebar · ← goes back to the row" },
  { keys: ["Shift", "F10"], label: "Open the row's menu", group: "Threads", note: "In the sidebar · or the context-menu key" },
  { keys: ["Escape"], label: "Close what's open", group: "Tools", note: "Innermost menu or dialog first, then Tools" },
];

const GROUPS: ShortcutDefinition["group"][] = ["General", "Conversation", "Threads", "Composer", "Tools"];

type SheetRow = Pick<ShortcutDefinition, "keys" | "label" | "group" | "note" | "alias"> & { id?: ShortcutDefinition["id"] };

/** Rough rendered height of a group, in rows: a heading, one row per
 * shortcut, a second line for a note and the Tools-tab legend's rows. Only
 * the ratio between groups matters. */
function groupWeight(rows: SheetRow[]): number {
  return rows.reduce((sum, row) => sum + 1
    + (row.note ? 0.55 : 0)
    + (row.id === "workspaceTab" ? STUDIO_SHORTCUT_DESTINATIONS.length * 0.85 : 0), 1);
}

/** One keycap per key, in the platform's modifier order (⌃⌥⇧⌘ on macOS,
 * Ctrl Shift Alt elsewhere), so a chord reads like the keys to press. */
function keyParts(keys: readonly string[]): string[][] {
  const order = isMacPlatform() ? ["Ctrl", "Alt", "Shift", "Mod"] : ["Mod", "Ctrl", "Shift", "Alt"];
  const seen = new Set<string>();
  const modifiers = order.filter((key) => keys.includes(key));
  const rest = keys.filter((key) => !order.includes(key));
  // Mod and Ctrl are both "Ctrl" off macOS: show it once.
  return [...modifiers, ...rest].filter((key) => {
    const name = !isMacPlatform() && key === "Mod" ? "Ctrl" : key;
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  }).map((key) => [key]);
}

function Keys({ keys }: { keys: readonly string[] }) {
  return <span className="shortcuts-keys">{keyParts(keys).map((part, index) => <Kbd key={index} variant="boxed" keys={part} />)}</span>;
}

/**
 * Read-only list of every shortcut (05 P19), opened with ⌘/, the palette,
 * the "…" menu or Settings → General → Help. The filter sits in the header;
 * typing anywhere in the sheet goes to it, and the first Escape clears it.
 * Whole groups are split into two columns of near-equal height
 * (`splitIntoColumns`), one column when the window is narrow.
 */
export function ShortcutsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const queryRef = useRef(query);
  queryRef.current = query;
  const bodyId = useId();
  useEffect(() => { if (!open) setQuery(""); }, [open]);

  // Window capture runs before the dialog's own Escape handler.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      const input = inputRef.current;
      if (!input || event.defaultPrevented || event.isComposing) return;
      const sheet = input.closest(".ui-dialog");
      if (!sheet || !(document.activeElement === document.body || sheet.contains(document.activeElement))) return;
      if (event.key === "Escape" && queryRef.current) {
        event.preventDefault();
        event.stopPropagation();
        setQuery("");
        return;
      }
      // Typing anywhere filters: a printable key lands in the field.
      if (document.activeElement === input || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.length !== 1 || (event.key === " " && document.activeElement instanceof HTMLButtonElement)) return;
      event.preventDefault();
      setQuery((current) => current + event.key);
      input.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  if (!open) return null;
  const terms = searchWords(query);
  const rows: SheetRow[] = [...SHORTCUTS, ...LOCAL_KEYS].filter((row) => matchesSearch(shortcutSearchText(row), terms));
  const visibleGroups = GROUPS.filter((group) => rows.some((row) => row.group === group));
  // Whole groups go to whichever column keeps the two closest in height, so
  // the sheet never ends one column far below the other (O5).
  const columns = splitIntoColumns(visibleGroups, (group) => groupWeight(rows.filter((row) => row.group === group)));
  const renderGroup = (group: ShortcutDefinition["group"]) => (
    <section key={group} className="shortcuts-group" aria-labelledby={`${bodyId}-${group}`}>
      <h3 id={`${bodyId}-${group}`}>{group}</h3>
      <ul>
        {rows.filter((row) => row.group === group).map((row) => (
          <li key={row.label}>
            <div className="shortcuts-row">
              <span className="shortcuts-label">
                <span>{row.label}</span>
                {row.note && <small>{row.note}</small>}
              </span>
              <span className="shortcuts-chords">
                <Keys keys={row.keys} />
                {row.alias && <><span className="shortcuts-or">or</span><Keys keys={row.alias} /></>}
              </span>
            </div>
            {row.id === "workspaceTab" && <ul className="shortcuts-legend" aria-label="Tools tabs">
              {STUDIO_SHORTCUT_DESTINATIONS.map((tab, index) => (
                <li key={tab} className="shortcuts-row is-nested">
                  <span className="shortcuts-label">{TAB_NAMES[tab]}</span>
                  <Keys keys={["Mod", "Alt", index === 9 ? "0" : String(index + 1)]} />
                </li>
              ))}
            </ul>}
          </li>
        ))}
      </ul>
    </section>
  );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Keyboard shortcuts"
      closeButton
      className="shortcuts-sheet"
      // The panel takes focus, so opening with the mouse shows no ring; the
      // first printable key moves focus into the filter.
      initialFocus={() => inputRef.current?.closest<HTMLElement>(".ui-dialog")}
      headerActions={<label className="shortcuts-filter">
        <Search size={14} aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder="Filter shortcuts"
          aria-label="Filter shortcuts"
          aria-controls={bodyId}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>}
    >
      <span className="sr-only" role="status">{query ? `${rows.length} ${rows.length === 1 ? "shortcut" : "shortcuts"} match` : ""}</span>
      <div className="shortcuts-sheet-body" id={bodyId} role="region" aria-label="Shortcut list">
        {!visibleGroups.length && <p className="shortcuts-empty">No shortcuts match “{query.trim()}”.</p>}
        {columns.map((column, index) => column.length > 0 && (
          <div key={index} className="shortcuts-column">{column.map(renderGroup)}</div>
        ))}
      </div>
    </Dialog>
  );
}

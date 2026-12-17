import {
  createContext, useContext, useId, useLayoutEffect, useRef,
  type ComponentType, type MouseEvent, type ReactNode,
} from "react";
import { ChevronRight, CircleAlert, Plus } from "lucide-react";
import { Switch } from "../ui/Switch";
import { PixelStatus } from "../ui/PixelStatus";
import { cx } from "../ui/cx";
import { searchWords } from "../../lib/searchMatch";

/**
 * Settings anatomy (05 P3/P4): section → card → rows. Every setting is one
 * `SettingRow`: a label, one sentence of description and one control on the
 * right. Status is a dot plus words, never a pill; actions are buttons.
 *
 * The rows keep the `set-*` class names that custom themes and the AI theme
 * tools already target (`.set-row`, `.set-card`, `.set-group`), so the whole
 * of Settings, including panes drawn by other components, shares one look.
 *
 * Search shows the real rows: the results page renders each matching page
 * inside a `SettingsFilter`, and rows whose id isn't a match render nothing.
 */

type FilterState = { ids: ReadonlySet<string>; terms: readonly string[] } | null;
const SettingsFilterContext = createContext<FilterState>(null);

export function SettingsFilter({ ids, query, children }: { ids: readonly string[]; query: string; children: ReactNode }) {
  const value = { ids: new Set(ids), terms: searchWords(query) };
  return <SettingsFilterContext.Provider value={value}>{children}</SettingsFilterContext.Provider>;
}

/** Whether a row (or block) is shown under the current search filter. */
export function useSettingsRowVisible(id: string | undefined): boolean {
  const filter = useContext(SettingsFilterContext);
  if (!filter) return true;
  return Boolean(id && filter.ids.has(id));
}

export function useSettingsFiltering(): boolean {
  return useContext(SettingsFilterContext) !== null;
}

/** The label with the searched words marked, as the palette marks them. */
function Highlight({ text }: { text: string }) {
  const filter = useContext(SettingsFilterContext);
  if (!filter || !filter.terms.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  const pattern = new RegExp(`(${filter.terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) parts.push(text.slice(last, at));
    parts.push(<mark key={at} className="set-mark">{match[0]}</mark>);
    last = at + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

/**
 * A section: 13/600 heading, an optional one-line note, then a card of rows.
 * `actions` sit at the right of the heading (Import…, Refresh). `bare` drops
 * the card for content that brings its own surface (theme gallery, editors).
 * Under a search filter a section with no matching rows hides itself.
 */
export function SettingsGroup({ id, title, note, actions, children, bare = false, className }: {
  id?: string;
  title?: ReactNode;
  note?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  bare?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const filtering = useSettingsFiltering();
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.hidden = filtering && !element.querySelector("[data-settings-row]");
  });
  return (
    <section ref={ref} className={cx("set-group", className)} id={id} data-settings-section={typeof title === "string" ? title : undefined}>
      {(title || actions) && <div className="set-group-head">
        {title && <h3 className="set-group-title" tabIndex={-1}>{title}</h3>}
        {actions && <div className="set-group-actions">{actions}</div>}
      </div>}
      {note && <p className="set-group-note">{note}</p>}
      {bare ? children : <div className="set-card">{children}</div>}
    </section>
  );
}

export type StatusTone = "ok" | "attention" | "error" | "unknown" | "busy";

/** Status is not a control: a 6px dot plus 12px words (05 P4). */
export function SettingStatus({ tone, children, title }: { tone: StatusTone; children: ReactNode; title?: string }) {
  return (
    <span className={cx("set-status", `is-${tone}`)} title={title} aria-live="polite">
      {tone === "busy" ? <PixelStatus state="working" size="xs" /> : <span className="set-status-dot" aria-hidden="true" />}
      <span>{children}</span>
    </span>
  );
}

type ToggleProps = { checked: boolean; onChange: (next: boolean) => void; disabled?: boolean };

/**
 * One setting. Variants:
 * - default: copy on the left, `control` (and `status` before it) on the right.
 * - `toggle`: the whole row is the click target for its switch.
 * - `onOpen` (nav): the whole row is a button with a trailing `value` and a chevron; it opens a sub-page.
 * - `stack`: the control sits below the copy at full width (editors, key fields, grids).
 * - `danger`: the action reads in red; keep the row last in its card.
 */
export function SettingRow({
  id,
  label,
  description,
  control,
  status,
  toggle,
  onOpen,
  value,
  stack = false,
  danger = false,
  indent = false,
  disabled = false,
  children,
  className,
}: {
  id?: string;
  label: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  status?: ReactNode;
  toggle?: ToggleProps;
  onOpen?: () => void;
  value?: ReactNode;
  stack?: boolean;
  danger?: boolean;
  indent?: boolean;
  disabled?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  const uid = useId();
  const visible = useSettingsRowVisible(id);
  if (!visible) return null;
  const labelId = `${uid}-label`;
  const descriptionId = description ? `${uid}-description` : undefined;
  const labelNode = typeof label === "string" ? <Highlight text={label} /> : label;

  if (onOpen) {
    return (
      <button type="button" className={cx("set-row", "is-nav", className)} data-settings-row={id} onClick={onOpen} disabled={disabled}
        aria-describedby={descriptionId}>
        <span className="set-copy">
          <strong id={labelId}>{labelNode}</strong>
          {description && <small id={descriptionId}>{description}</small>}
        </span>
        <span className="set-control">
          {status}
          {value != null && <span className="set-value">{value}</span>}
          <ChevronRight size={14} aria-hidden="true" className="set-chevron" />
        </span>
      </button>
    );
  }

  const onRowClick = toggle && !toggle.disabled && !disabled ? (event: MouseEvent<HTMLDivElement>) => {
    // The switch handles its own clicks; links and buttons in the copy keep theirs.
    if ((event.target as HTMLElement).closest("button, a, input, select, textarea, [role='switch']")) return;
    toggle.onChange(!toggle.checked);
  } : undefined;

  return (
    <div
      className={cx("set-row", toggle && "is-toggle", stack && "stack", danger && "is-danger", indent && "is-indented", disabled && "is-disabled", className)}
      data-settings-row={id}
      onClick={onRowClick}
    >
      <div className="set-copy">
        <strong id={labelId}>{labelNode}</strong>
        {description && <small id={descriptionId}>{description}</small>}
      </div>
      {(control || status || toggle) && <div className="set-control">
        {status}
        {control}
        {toggle && <Switch checked={toggle.checked} labelledBy={labelId} describedBy={descriptionId} disabled={toggle.disabled || disabled} onChange={toggle.onChange} />}
      </div>}
      {children}
    </div>
  );
}

/**
 * Arbitrary content that search can show or hide as one row (a theme grid, a
 * list). A matching block shows whole: the rows inside it aren't filtered.
 */
export function SettingsBlock({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  const visible = useSettingsRowVisible(id);
  if (!visible) return null;
  return <div className={cx("set-block", className)} data-settings-row={id}>
    <SettingsFilterContext.Provider value={null}>{children}</SettingsFilterContext.Provider>
  </div>;
}

/** The end of a list: "+ Add server". Opens the add form (a dialog), never an always-open form. */
export function SettingsAddRow({ label, onClick, disabled, reason }: { label: string; onClick: () => void; disabled?: boolean; reason?: string }) {
  return (
    <button type="button" className="set-add-row" onClick={onClick} disabled={disabled} title={disabled ? reason : undefined}>
      <Plus size={14} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}

/** An empty list inside a card: icon tile, title, one line, an optional action. */
export function SettingsEmptyRow({ icon: Icon, title, detail, action }: {
  icon?: ComponentType<{ size?: number | string; "aria-hidden"?: boolean | "true" | "false" }>;
  title: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="set-empty-row">
      {Icon && <span className="set-empty-icon" aria-hidden="true"><Icon size={16} aria-hidden="true" /></span>}
      <span className="set-copy">
        <strong>{title}</strong>
        {detail && <small>{detail}</small>}
      </span>
      {action && <span className="set-control">{action}</span>}
    </div>
  );
}

/** Something failed to load or save: what happened, and how to try again. */
export function SettingsErrorRow({ title, detail, action }: { title: ReactNode; detail?: ReactNode; action?: ReactNode }) {
  return (
    <div className="set-error-row" role="alert">
      <CircleAlert size={16} aria-hidden="true" className="set-error-icon" />
      <span className="set-copy">
        <strong>{title}</strong>
        {detail && <small>{detail}</small>}
      </span>
      {action && <span className="set-control">{action}</span>}
    </div>
  );
}

/** Loading inside a row's control slot. */
export function SettingsChecking({ children = "Checking…" }: { children?: ReactNode }) {
  return <span className="set-status is-busy"><PixelStatus state="working" size="xs" /><span>{children}</span></span>;
}

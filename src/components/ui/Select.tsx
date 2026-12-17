import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cx } from "./cx";
import { Menu, MenuItem, MenuSection } from "./Menu";

export interface SelectOption {
  value: string;
  label: string;
  /** Second line in the menu (and under the value in a `detailed` trigger). */
  detail?: string;
  icon?: ReactNode;
  disabled?: boolean;
  /** Group heading this option belongs to. */
  group?: string;
  keywords?: string;
}

/**
 * Single choice (02 P9.4, 05 P15). The trigger is the Input box (28px md,
 * 32px lg) with the value and a trailing chevron; it opens a Menu of radio
 * items anchored to it, at least as wide as the trigger. A search field
 * appears automatically past 10 options. For model catalogs with favourites
 * and "show all", keep using `AppSelectMenu`.
 */
export function Select({ value, options, onChange, label, placeholder = "Choose…", size = "md", detailed = false, disabled, className }: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  /** Accessible name. */
  label: string;
  placeholder?: string;
  size?: "md" | "lg";
  /** Show the selected option's detail as a second line in the trigger. */
  detailed?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const [query, setQuery] = useState("");
  const selected = options.find((option) => option.value === value);
  const searchable = options.length > 10;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((option) => `${option.label} ${option.detail ?? ""} ${option.keywords ?? ""}`.toLowerCase().includes(q));
  }, [options, query]);
  const groups = useMemo(() => {
    const out: Array<{ group?: string; items: SelectOption[] }> = [];
    for (const option of filtered) {
      const last = out[out.length - 1];
      if (last && last.group === option.group) last.items.push(option);
      else out.push({ group: option.group, items: [option] });
    }
    return out;
  }, [filtered]);
  const items = (list: SelectOption[]) => list.map((option) => (
    <MenuItem key={option.value} selected={option.value === value} disabled={option.disabled} icon={option.icon} description={option.detail} onSelect={() => onChange(option.value)}>
      {option.label}
    </MenuItem>
  ));
  return (
    <Menu
      label={`${label} choices`}
      matchTriggerWidth
      onOpenChange={(open) => { if (!open) setQuery(""); }}
      trigger={(props, { open }) => (
        <button
          {...props}
          type="button"
          disabled={disabled}
          aria-label={label}
          className={cx("ui-select", `ui-field-${size}`, open && "is-open", detailed && selected?.detail && "is-detailed", className)}
        >
          {selected?.icon && <span className="ui-select-icon">{selected.icon}</span>}
          <span className="ui-select-value">
            <span className={cx("ui-truncate", !selected && "is-placeholder")}>{selected?.label ?? placeholder}</span>
            {detailed && selected?.detail && <small className="ui-truncate">{selected.detail}</small>}
          </span>
          <ChevronDown size={14} aria-hidden="true" className="ui-select-chevron" />
        </button>
      )}
    >
      {searchable && <div className="ui-menu-search">
        <input aria-label={`Search ${label}`} placeholder="Search…" value={query} onChange={(event) => setQuery(event.target.value)} autoFocus />
      </div>}
      {groups.map((group, index) => group.group
        ? <MenuSection key={`${group.group}-${index}`} label={group.group}>{items(group.items)}</MenuSection>
        : <div key={`g-${index}`}>{items(group.items)}</div>)}
      {filtered.length === 0 && <p className="ui-menu-empty" role="status">No matches</p>}
    </Menu>
  );
}

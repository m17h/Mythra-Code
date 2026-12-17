import { useId, useRef, type RefObject } from "react";
import { Check, ChevronDown, Eye, ShieldAlert, ShieldCheck } from "lucide-react";
import type { PermissionMode } from "../types";
import { useMenuKeyboard } from "../hooks/useMenuKeyboard";

export function permissionLabel(mode: PermissionMode): string {
  if (mode === "read-only") return "Read only";
  if (mode === "full") return "Full access";
  return "Ask to act";
}

/** The icon follows the mode, so Full access reads as risky at rest (03 P3). */
function PermissionIcon({ mode, size = 16 }: { mode: PermissionMode; size?: number }) {
  if (mode === "read-only") return <Eye size={size} aria-hidden="true" />;
  if (mode === "full") return <ShieldAlert size={size} aria-hidden="true" />;
  return <ShieldCheck size={size} aria-hidden="true" />;
}

const LOCAL_DESCRIPTION: Record<PermissionMode, string> = {
  "read-only": "Reads files. Never edits or runs commands.",
  ask: "Asks you before actions that need your OK.",
  full: "Edits and runs anything on this computer without asking.",
};

/** What "Ask to act" means for each provider's own permission model (M03). */
export function permissionDescriptions(provider: string): Record<PermissionMode, string> {
  if (provider === "claude") return { ...LOCAL_DESCRIPTION, ask: "Asks before each file edit or command." };
  if (provider === "openai" || provider === "openai_custom" || provider === "openrouter" || provider === "lmstudio") {
    return { ...LOCAL_DESCRIPTION, ask: "Edits this project. Asks before anything else." };
  }
  return LOCAL_DESCRIPTION;
}
const MODES: PermissionMode[] = ["read-only", "ask", "full"];

/**
 * The composer's Access control (03 P3): a 28px trigger whose icon follows
 * the mode (orange for Full access), opening a 320px menu with one row per
 * mode. Number keys 1–3 pick a row. The menu stays inside `rootRef` so the
 * caller's outside-press handling keeps working.
 */
export function PermissionPicker({ value, open, rootRef, description = LOCAL_DESCRIPTION, disabledReason, onOpenChange, onChange }: {
  value: PermissionMode;
  open: boolean;
  rootRef: RefObject<HTMLDivElement | null>;
  description?: Record<PermissionMode, string>;
  /** Says why a mode can't be chosen on the machine in use. */
  disabledReason?: (mode: PermissionMode) => string | undefined;
  onOpenChange: (open: boolean) => void;
  onChange: (mode: PermissionMode) => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const keys = useMenuKeyboard({ open, setOpen: onOpenChange, menuRef, triggerRef });
  const choose = (mode: PermissionMode) => {
    if (disabledReason?.(mode)) return;
    onChange(mode);
    onOpenChange(false);
    triggerRef.current?.focus();
  };
  return <div className={`permission-control ${open ? "open" : ""}`} ref={rootRef}>
    <button
      ref={triggerRef}
      type="button"
      className={`toolbar-button composer-pill permission-trigger mode-${value}`}
      onClick={() => onOpenChange(!open)}
      onPointerDown={keys.onTriggerPointerDown}
      onKeyDown={keys.onTriggerKeyDown}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      // The accessible name starts with the words on screen (voice control
      // users say what they see); "access" says which setting it is.
      aria-label={`${permissionLabel(value)}, access`}
      title={`Access: ${permissionLabel(value)}`}
    >
      <PermissionIcon mode={value} />
      <span className="composer-pill-label">{permissionLabel(value)}</span>
      <ChevronDown size={12} className="composer-pill-chevron" aria-hidden="true" />
    </button>
    {open && (
      <div
        ref={menuRef}
        id={menuId}
        className="permission-menu"
        role="menu"
        aria-label="Access"
        onKeyDown={(event) => {
          const index = ["1", "2", "3"].indexOf(event.key);
          if (index >= 0 && !event.metaKey && !event.ctrlKey && !event.altKey) {
            event.preventDefault();
            // A digit picks the safer modes at once; for Full access it only
            // moves focus to the row, so one stray key can't grant it.
            if (MODES[index] === "full" && value !== "full") menuRef.current?.querySelectorAll<HTMLElement>("[role='menuitemradio']")[index]?.focus();
            else choose(MODES[index]);
            return;
          }
          keys.onMenuKeyDown(event);
        }}
      >
        <div className="permission-menu-heading" role="presentation">Access</div>
        {MODES.map((mode, index) => {
          const reason = disabledReason?.(mode);
          const reasonId = reason ? `${menuId}-${mode}-reason` : undefined;
          return <button
            type="button"
            key={mode}
            role="menuitemradio"
            aria-checked={value === mode}
            aria-disabled={reason ? true : undefined}
            aria-describedby={reasonId}
            aria-keyshortcuts={String(index + 1)}
            className={`permission-option mode-${mode}${value === mode ? " selected" : ""}${reason ? " unavailable" : ""}`}
            tabIndex={-1}
            onClick={() => choose(mode)}
          >
            <PermissionIcon mode={mode} />
            <span className="permission-option-copy">
              <strong>{permissionLabel(mode)}</strong>
              <small id={reasonId}>{reason ?? description[mode]}</small>
            </span>
            <span className="permission-option-end" aria-hidden="true">
              {value === mode ? <Check size={14} /> : <kbd>{index + 1}</kbd>}
            </span>
          </button>;
        })}
        <p className="permission-menu-note">Applies from your next message.</p>
      </div>
    )}
  </div>;
}

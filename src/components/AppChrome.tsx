// `data-ct-control` marks the buttons a custom theme may give bounded
// hover/focus motion (src/lib/customThemes/previewScenes.ts CONTROL_TARGETS).
// The window chrome around the shared views, written once. App.tsx fills it
// with live state; the hidden theme preview (src/themePreview) fills it with
// sample content, so a theme preview always draws this exact markup.

import type { CSSProperties, ReactNode } from "react";
import { PanelLeftClose, Paperclip, Plus, Settings } from "lucide-react";
import { IconButton } from "./ui";
import { MythraMark } from "./MythraMark";
import { themeColorScheme } from "../lib/appConfig";
import { formatShortcut, withShortcut } from "../lib/shortcuts";
import type { CustomThemeId, ThemeSpec } from "../lib/customThemes/spec";
import type { ChatFont, ClaudeLogoStyle, CursorLogoStyle, OpenAILogoStyle, Provider, ThemeName } from "../types";

/** The effects a custom theme switches on, as the shell's `data-ct-fx` list. */
export function themeEffectNames(spec: ThemeSpec | null): string {
  if (!spec) return "";
  return Object.keys(spec.effects ?? {}).filter((key) => (spec.effects as Record<string, unknown>)[key]).join(" ");
}

/** The `.app-shell` attributes every theme, font and scale rule keys off. */
export function shellThemeAttributes(options: {
  base: ThemeName;
  customThemeId?: CustomThemeId;
  motion: "on" | "paused";
  effects: string;
  provider: Provider;
  chatFont: ChatFont;
  /** A resolved font-family for a custom chat font. */
  chatFontFamily?: string;
  logos: { openai?: OpenAILogoStyle; claude?: ClaudeLogoStyle; cursor?: CursorLogoStyle };
  /** 1 = 100%. */
  uiScale: number;
}) {
  return {
    "data-theme": options.base,
    "data-color-scheme": themeColorScheme(options.base),
    "data-custom-theme": options.customThemeId,
    "data-theme-motion": options.customThemeId ? options.motion : undefined,
    "data-ct-fx": options.effects || undefined,
    "data-model-provider": options.provider,
    "data-chat-font": options.chatFont,
    "data-openai-logo": options.logos.openai,
    "data-claude-logo": options.logos.claude,
    "data-cursor-logo": options.logos.cursor,
    style: {
      zoom: options.uiScale,
      "--ui-scale": options.uiScale,
      ...(options.chatFontFamily ? { "--chat-font": options.chatFontFamily } : {}),
    } as CSSProperties,
  };
}

/**
 * The sidebar's 48px header row (01 P2/P3): the machine switcher and the
 * collapse button. On macOS the traffic lights sit at its start (the row's
 * --traffic-inset); elsewhere the Mythra mark is the only brand mark. The
 * empty part of the row drags the window.
 */
export function SidebarBrand({ machineSwitcher, onHide, showMark = true }: { machineSwitcher?: ReactNode; onHide: () => void; showMark?: boolean }) {
  return <div className="sidebar-brand sidebar-header" data-tauri-drag-region>
    {showMark && <span className="brand-mark" aria-hidden="true"><MythraMark /></span>}
    {machineSwitcher}
    <IconButton className="collapse-button" data-ct-control="sidebar-icon" icon={PanelLeftClose} label="Hide sidebar" shortcut={formatShortcut("toggleSidebar")}
      onClick={onHide} aria-keyshortcuts="Meta+Backslash Control+Backslash" />
  </div>;
}

export function NewThreadButton({ onClick, disabled, title }: { onClick: () => void; disabled?: boolean; title: string }) {
  return <button className="new-thread-button" data-ct-control="new-thread" onClick={onClick} disabled={disabled} title={title}>
    <Plus size={16} />
    <span>New thread</span>
    <kbd>{formatShortcut("newThread")}</kbd>
  </button>;
}

/** Settings, and beside it the quota meter when the provider has one (01 P8). */
export function SidebarFooter({ label, onOpen, onPreload, meter }: { label: string; onOpen: () => void; onPreload?: () => void; meter?: ReactNode }) {
  return <div className="sidebar-footer">
    <button className="sidebar-settings" data-ct-control="sidebar-settings" aria-keyshortcuts="Meta+Comma Control+Comma" title={withShortcut("Settings", "settings")} onClick={onOpen} onMouseEnter={onPreload} onFocus={onPreload} onPointerDown={onPreload}>
      <Settings size={16} />
      <span>{label}</span>
      <kbd aria-hidden="true">{formatShortcut("settings")}</kbd>
    </button>
    {meter}
  </div>;
}

/** The context meter under the composer. The line always keeps its height, even
 *  before the first reading, so the composer never moves when the meter appears. */
export function ComposerCaption({ contextPercent, costEstimate }: { contextPercent: number | null; costEstimate?: string | null }) {
  if (contextPercent === null) return <div className="composer-caption" aria-hidden="true">{"\u00a0"}</div>;
  return <div className="composer-caption">
    <span className={`context-meter ${contextPercent > 80 ? "warn" : ""}`} title={costEstimate ? "Context window used by this conversation, and its estimated API cost" : "Context window used by this conversation"}>
      Context <span className="ui-num">{Math.round(contextPercent)}</span>% used
      {costEstimate ? <> · <span className="ui-num">{costEstimate}</span></> : null}
    </span>
  </div>;
}

export function AttachButton({ count, onClick }: { count: number; onClick: () => void }) {
  return <button type="button" className={`toolbar-button attach-button ${count ? "has-attachments" : ""}`} data-ct-control="attach" onClick={onClick} title="Attach files or images" aria-label={count ? `Attach, ${count} attached` : "Attach"}>
    <Paperclip size={14} aria-hidden="true" />
    {count ? count : "Attach"}
  </button>;
}

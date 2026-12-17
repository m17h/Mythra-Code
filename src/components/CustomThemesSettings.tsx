import "./CustomThemesSettings.css";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, RotateCcw, Sparkles, TriangleAlert } from "lucide-react";
import { AppSelectMenu, type AppSelectOption } from "./AppSelectMenu";
import { rovingChoiceKeyDown, SettingInfo } from "./SettingsBits";
import { Button } from "./ui/Button";
import { SettingRow, SettingsBlock, SettingsEmptyRow, SettingsGroup } from "./settings/SettingRow";
import { SmoothDisclosure } from "./SmoothDisclosure";
import { ThemeLibraryDialog, type ThemeLibraryFocus } from "./ThemeLibraryDialog";
import { useReducedMotion } from "./customThemeBits";
import { DEFAULT_SETTINGS, THEMES, customThemeIdOf, customThemeSetting } from "../lib/appConfig";
import { confirmDialog } from "../lib/confirmDialog";
import { formatShortcut } from "../lib/shortcuts";
import {
  deleteCustomTheme,
  headSpec,
  setThemeDisabled,
  useCustomThemes,
  type CustomThemeRecord,
  type ThemeDisabledReason,
} from "../lib/customThemes/store";
import type { CustomThemeId } from "../lib/customThemes/spec";
import type { AppSettings, Provider, ThemeId } from "../types";

/** What "Design a theme with AI" starts: a new chat on this model, ready for theming. */
export interface ThemeDesignerChoice {
  provider: Provider;
  model: string;
  targetThemeId?: CustomThemeId;
}

export interface DeletedCustomTheme {
  record: CustomThemeRecord;
  /** Whether it was the theme chosen here when it was deleted. */
  wasSelected: boolean;
  restore: () => boolean;
}

export interface ThemeDesignerOptions {
  providers: AppSelectOption[];
  models: (provider: Provider) => AppSelectOption[];
  /** Why a provider can't run a conversation right now (signed out), if it can't. */
  issue: (provider: Provider) => string | null;
  initial: { provider: Provider; model: string };
}

/** The newest palette request already answered (see `libraryRequest`). */
let handledLibraryRequest = 0;

const SAFE_MODE_COPY: Record<ThemeDisabledReason, (name: string) => string> = {
  "boot-failure": (name) => `“${name}” was turned off because Mythra Code didn't start cleanly with it.`,
  "render-error": (name) => `“${name}” was turned off after part of the app failed to draw with it.`,
  invalid: (name) => `“${name}” no longer passes the theme checks in this version, so Mythra Code is using its base theme instead.`,
};

export function CustomThemesSettings({
  selectedTheme,
  onSelectTheme,
  settings,
  active,
  designer,
  onDesign,
  onDeleted,
  libraryRequest = 0,
}: {
  /** The theme chosen in Settings (the draft). */
  selectedTheme: ThemeId;
  onSelectTheme: (theme: ThemeId) => void;
  settings: Pick<AppSettings, "themeMotion" | "customThemeTools">;
  /** Settings is open on Appearance: previews may animate. */
  active: boolean;
  designer: ThemeDesignerOptions;
  onDesign: (choice: ThemeDesignerChoice) => void;
  onDeleted: (deleted: DeletedCustomTheme) => void;
  /** Changes (to a new non-zero value) to open the Theme library, e.g. from the command palette. */
  libraryRequest?: number;
}) {
  const library = useCustomThemes();
  const themes = library.themes;
  const selectedId = customThemeIdOf(selectedTheme);
  const [designOpen, setDesignOpen] = useState(false);
  const [designTarget, setDesignTarget] = useState<CustomThemeId | undefined>(undefined);
  // Open with an optional theme to land on; null while closed.
  const [libraryOpen, setLibraryOpen] = useState<{ focus: ThemeLibraryFocus | null } | null>(null);
  const sectionRef = useRef<HTMLDivElement>(null);
  // Without an opener (the palette's "Open theme library"), focus returns to
  // the Theme library row, or the section, never to <body>.
  const libraryFallback = () => sectionRef.current?.querySelector<HTMLElement>('[data-settings-row="appearance.custom-themes"] button, [data-settings-row="appearance.custom-themes"]')
    ?? sectionRef.current?.querySelector<HTMLElement>(".set-group-title") ?? null;
  const libraryOpenerRef = useRef<HTMLElement | null>(null);
  const designId = useId();
  const reducedMotion = useReducedMotion();
  const motionPaused = settings.themeMotion === "paused";
  const motionAllowed = active && !motionPaused && !reducedMotion;

  const openLibrary = useCallback((focus: ThemeLibraryFocus | null = null, opener?: HTMLElement | null) => {
    libraryOpenerRef.current = opener ?? null;
    setLibraryOpen({ focus });
  }, []);
  // The palette's "Open theme library" arrives as a new request number. It is
  // remembered outside the component: switching pages remounts this section.
  useEffect(() => {
    if (!libraryRequest || !active || libraryRequest <= handledLibraryRequest) return;
    handledLibraryRequest = libraryRequest;
    if (themes.length) openLibrary();
  }, [libraryRequest, active, themes.length, openLibrary]);

  const disabledThemes = themes.filter((record) => record.disabledReason);
  const inUse = selectedId ? themes.find((record) => record.id === selectedId) ?? null : null;
  const openDesigner = (target?: CustomThemeId) => {
    setDesignTarget(target);
    setDesignOpen(true);
  };

  const removeTheme = async (record: CustomThemeRecord): Promise<boolean> => {
    const spec = headSpec(record);
    const wasSelected = selectedId === record.id;
    const baseName = THEMES.find((theme) => theme.id === spec.base)?.name ?? spec.base;
    const confirmed = await confirmDialog(
      `Delete “${spec.name}”?\n\nThis removes the theme and all of its history.${wasSelected ? ` Mythra Code will switch to ${baseName}, its base theme.` : ""}`,
      { confirmLabel: "Delete theme", cancelLabel: "Keep theme", tone: "danger" },
    );
    if (!confirmed) return false;
    const { record: removed, restore } = deleteCustomTheme(record.id);
    if (!removed) return false;
    if (wasSelected) onSelectTheme(spec.base);
    onDeleted({ record: removed, wasSelected, restore });
    return true;
  };

  const builtInSelected = THEMES.some((theme) => theme.id === selectedTheme);
  return (
    <div ref={sectionRef} className="ct-settings" id="appearance-custom-themes">
      <SettingsGroup id="appearance-theme" title="Theme" bare
        actions={selectedTheme !== DEFAULT_SETTINGS.theme ? <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => onSelectTheme(DEFAULT_SETTINGS.theme)}>Use default</Button> : undefined}>
        <SettingsBlock id="appearance.theme">
          {/* A gallery of tiles: the designer first, then the built-in themes,
              then the custom theme in use. One radio group for the choices. */}
          <div className="theme-grid" role="radiogroup" aria-label="Theme" onKeyDown={rovingChoiceKeyDown}>
            <button type="button" className="theme-card theme-card-design" aria-controls={designId} aria-expanded={designOpen} onClick={() => openDesigner()}>
              <span className="theme-preview theme-preview-design" aria-hidden="true"><Sparkles size={16} /></span>
              <span><strong>Design a theme</strong><small>With AI</small></span>
            </button>
            {THEMES.map((theme, index) => {
              const selected = selectedTheme === theme.id;
              return (
                <button type="button" key={theme.id} className={`theme-card${selected ? " selected" : ""}`} role="radio" aria-checked={selected}
                  // With a custom theme chosen, the first tile keeps the group reachable by Tab.
                  tabIndex={selected || (!builtInSelected && !inUse && index === 0) ? 0 : -1}
                  title={theme.description} onClick={() => onSelectTheme(theme.id)}>
                  {/* A miniature of the app: ground, sidebar, content, and the
                      accent doing the one job it does in the real window. */}
                  <span className="theme-preview" style={{ background: theme.swatches[0] }} aria-hidden="true">
                    <i className="theme-preview-rail" style={{ background: theme.swatches[1] }} />
                    <i className="theme-preview-body" style={{ background: theme.swatches[1] }} />
                    <i className="theme-preview-active" style={{ background: theme.swatches[2], color: theme.swatches[2] }} />
                    <i className="theme-preview-accent" style={{ background: theme.swatches[2] }} />
                  </span>
                  <span><strong>{theme.name}</strong><small>{theme.description}</small></span>
                  {selected && <Check size={14} aria-hidden="true" />}
                </button>
              );
            })}
            {inUse && <button type="button" className="theme-card selected" role="radio" aria-checked tabIndex={0}
              title="Open the Theme library" onClick={(event) => openLibrary({ id: inUse.id }, event.currentTarget)}>
              <span className="theme-preview theme-preview-custom" aria-hidden="true"><Sparkles size={14} /></span>
              <span><strong>{headSpec(inUse).name}</strong><small>Custom theme</small></span>
              <Check size={14} aria-hidden="true" />
            </button>}
          </div>
        </SettingsBlock>
        {disabledThemes.map((record) => (
          <div key={record.id} className="ct-safe-notice" role="status">
            <TriangleAlert size={16} aria-hidden="true" />
            <div className="ct-safe-notice-copy">
              <strong>{SAFE_MODE_COPY[record.disabledReason!](headSpec(record).name)}</strong>
              <small>Your theme and its history are kept. Turn it back on to try it again.</small>
            </div>
            <div className="ct-safe-notice-actions">
              <Button size="sm" onClick={() => openDesigner(record.id)}>Ask a model to fix it</Button>
              <Button size="sm" onClick={() => {
                setThemeDisabled(record.id, null);
                onSelectTheme(customThemeSetting(record.id));
              }}>Turn it back on</Button>
            </div>
          </div>
        ))}
        <SmoothDisclosure open={designOpen} id={designId} className="ct-design-disclosure">
          {designOpen && <DesignPanel
            options={designer}
            target={designTarget ? themes.find((record) => record.id === designTarget) ?? null : null}
            toolsOff={settings.customThemeTools === false}
            onCancel={() => setDesignOpen(false)}
            onStart={(choice) => {
              setDesignOpen(false);
              onDesign({ ...choice, ...(designTarget ? { targetThemeId: designTarget } : {}) });
            }}
          />}
        </SmoothDisclosure>
      </SettingsGroup>

      <SettingsGroup title="Custom themes">
        {themes.length > 0
          ? <SettingRow id="appearance.custom-themes" label="Theme library" description={`${inUse ? `Using “${headSpec(inUse).name}”. ` : ""}Preview, use and manage the themes you’ve designed.`}
            value={`${themes.length} ${themes.length === 1 ? "theme" : "themes"}`} onOpen={() => openLibrary(null, document.activeElement as HTMLElement | null)} />
          : <SettingsBlock id="appearance.custom-themes">
            <SettingsEmptyRow icon={Sparkles} title="No custom themes yet" detail="Describe a look and a model builds it: colours, fonts and optional animations."
              action={<Button size="sm" icon={Sparkles} aria-controls={designId} aria-expanded={designOpen} onClick={() => openDesigner()}>Design a theme</Button>} />
          </SettingsBlock>}
      </SettingsGroup>

      {libraryOpen && <ThemeLibraryDialog
        themes={themes}
        selectedId={selectedId && themes.some((record) => record.id === selectedId) ? selectedId : null}
        initialFocus={libraryOpen.focus}
        motionAllowed={motionAllowed}
        host={sectionRef.current?.closest<HTMLElement>(".settings-surface") ?? null}
        returnFocus={() => {
          const opener = libraryOpenerRef.current;
          return opener && opener.isConnected && opener !== document.body ? opener : libraryFallback();
        }}
        onUse={(id) => onSelectTheme(customThemeSetting(id))}
        onDesign={(target) => {
          // One design flow: close the library and open the panel here.
          setLibraryOpen(null);
          openDesigner(target);
          requestAnimationFrame(() => document.getElementById(designId)?.scrollIntoView?.({ block: "nearest" }));
        }}
        onDelete={removeTheme}
        onClose={() => setLibraryOpen(null)}
      />}
    </div>
  );
}

/** Appearance → Theme animations, with its dependent background switch indented under it. */
export function ThemeMotionSettings({ settings, onSettingsChange }: {
  settings: Pick<AppSettings, "themeMotion" | "themePauseInBackground">;
  onSettingsChange: (patch: Partial<Pick<AppSettings, "themeMotion" | "themePauseInBackground">>) => void;
}) {
  const reducedMotion = useReducedMotion();
  const motionPaused = settings.themeMotion === "paused";
  return <>
    <SettingRow id="appearance.theme-animations" label="Theme animations"
      description={reducedMotion ? "Your system asks apps to reduce motion, so theme animations stay paused." : "Play the animations in custom themes."}
      toggle={{ checked: !motionPaused && !reducedMotion, disabled: reducedMotion, onChange: (next) => onSettingsChange({ themeMotion: next ? "on" : "paused" }) }} />
    <SettingRow id="appearance.theme-pause" label="Pause in the background" indent description="Stop animations while Mythra Code isn’t the active window."
      toggle={{ checked: settings.themePauseInBackground !== false, disabled: motionPaused || reducedMotion, onChange: (next) => onSettingsChange({ themePauseInBackground: next }) }} />
  </>;
}

/** Appearance → Models can change themes (a sub-page). */
export function ThemeToolsSettings({ settings, onAccessChange }: {
  settings: Pick<AppSettings, "customThemeTools" | "customThemeScreenshots">;
  onAccessChange: (key: "customThemeTools" | "customThemeScreenshots", enabled: boolean) => void;
}) {
  const toolsOn = settings.customThemeTools !== false;
  return <>
    <SettingsGroup title="In chats">
      <SettingRow id="appearance.theme-tools" label="Theme tools in chats"
        description={<>Models can create, adjust and undo themes without asking. Only you can delete a theme. <SettingInfo label="About theme tools">
          <p>Works in chats and project threads started on this device. Each edit is saved as a new version you can undo.</p>
          <p>Not available to sub-agents, workflows, scheduled prompts or threads with provider-native sub-agents on.</p>
        </SettingInfo></>}
        toggle={{ checked: toolsOn, onChange: (next) => onAccessChange("customThemeTools", next) }} />
      <SettingRow id="appearance.theme-screenshots" label="Let models see theme previews" indent
        description={<>Models can look at a hidden copy of the app filled with sample content. The picture goes to that model&rsquo;s provider. <SettingInfo label="About theme previews">
          <p>It can show a sample conversation, a new thread, the welcome screen, every Tools tab, Settings and the command palette, including buttons in hover, focus or pressed states, while you keep working anywhere in the app. Pictures are sent only to models that accept images.</p>
          <p>It never shows your projects, threads, files or accounts. Turning this off also stops the layout-only previews a model gets when its theme isn&rsquo;t on your screen.</p>
        </SettingInfo></>}
        toggle={{ checked: settings.customThemeScreenshots !== false, disabled: !toolsOn, onChange: (next) => onAccessChange("customThemeScreenshots", next) }} />
    </SettingsGroup>
    <p className="set-footnote"><kbd className="ui-kbd ui-kbd-boxed">{formatShortcut("resetTheme")}</kbd> switches back to the default theme at any time, even from a menu or a dialog.</p>
  </>;
}

function DesignPanel({ options, target, toolsOff, onCancel, onStart }: {
  options: ThemeDesignerOptions;
  target: CustomThemeRecord | null;
  toolsOff: boolean;
  onCancel: () => void;
  onStart: (choice: { provider: Provider; model: string }) => void;
}) {
  const [provider, setProvider] = useState<Provider>(options.initial.provider);
  const [model, setModel] = useState(options.initial.model);
  const models = useMemo(() => options.models(provider), [options, provider]);
  const issue = options.issue(provider);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { headingRef.current?.focus({ preventScroll: true }); }, []);
  const switchProvider = (next: Provider) => {
    if (next === provider) return;
    setProvider(next);
    const fresh = options.models(next);
    setModel(fresh.find((option) => !option.disabled && option.value)?.value ?? "");
  };
  const name = target ? headSpec(target).name : "";
  return (
    <div className="set-card ct-design" role="group" aria-label={target ? `Adjust ${name} with AI` : "Design a theme with AI"}>
      <div className="ct-design-head">
        <h5 ref={headingRef} tabIndex={-1}>{target ? `Adjust “${name}” with AI` : "Design a theme with AI"}</h5>
        <p>Opens a new chat with the model you choose. Describe the look you want and watch it build the theme.</p>
      </div>
      <div className="ct-design-fields">
        <div className="field-label">
          <span>Provider</span>
          <AppSelectMenu portal value={provider} options={options.providers} ariaLabel="Theme designer provider" onChange={(value) => switchProvider(value as Provider)} />
        </div>
        <div className="field-label">
          <span>Model</span>
          {models.length
            ? <AppSelectMenu portal value={model} options={models} ariaLabel="Theme designer model" placeholder="Choose a model…" searchable={models.length > 8}
              onChange={setModel} />
            : <input className="ct-model-input" aria-label="Theme designer model ID" maxLength={160} value={model} placeholder="vendor/model-name" spellCheck={false} onChange={(event) => setModel(event.target.value)} />}
        </div>
      </div>
      {issue && <p className="ct-design-note" role="note">{issue}</p>}
      {toolsOff && <p className="ct-design-note" role="note">Theme tools in chats is off, so the model can describe a theme but not build it. Turn it on in Models can change themes first.</p>}
      <div className="ct-design-actions">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" icon={Sparkles} disabled={Boolean(issue) || !model.trim()} onClick={() => onStart({ provider, model: model.trim() })}>Start</Button>
      </div>
    </div>
  );
}

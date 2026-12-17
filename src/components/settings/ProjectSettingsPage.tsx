import { FolderCog, Palette, RotateCcw, Trash2 } from "lucide-react";
import { AppSelectMenu, type AppSelectOption } from "../AppSelectMenu";
import { chatFontName, chatFontOptions } from "../ChatFontPicker";
import { Button } from "../ui/Button";
import { SettingRow, SettingsEmptyRow, SettingsGroup } from "./SettingRow";
import { PROVIDER_OPTIONS, modelOptionsForProvider, savedClaudeModelDisplay, themeSettingName, type ModelCatalogs } from "./settingsModels";
import { EFFORT_SLIDER_STYLES, THEMES } from "../../lib/appConfig";
import { confirmDialog } from "../../lib/confirmDialog";
import { useCustomFontFaces, useCustomFonts } from "../../lib/customFonts";
import { headSpec, useCustomThemes } from "../../lib/customThemes/store";
import { favoriteModels, type ModelFavorites } from "../../lib/modelFavorites";
import type { AppSettings, ChatFont, EffortSliderStyle, Project, ProjectDefaults, Provider, ThemeId } from "../../types";

/** "Overrides" when a project has its own defaults, otherwise the app's. */
export function projectSettingsSummary(project: Project): string {
  const parts: string[] = [];
  if (project.overrides?.defaults) parts.push("Own defaults");
  if (project.overrides?.subagents && !project.overrides.subagents.inheritLimit) parts.push(`Sub-agent limit ${project.overrides.subagents.maxConcurrent}`);
  return parts.length ? parts.join(" · ") : "App defaults";
}

/** The list on the Projects page: every project, each opening its own sub-page. */
export function ProjectList({ projects, activeProjectId, onOpen }: {
  projects: Project[];
  activeProjectId: string | null;
  onOpen: (projectId: string) => void;
}) {
  return (
    <SettingsGroup id="projects-list" title="Your projects" note="A project can start new threads with its own provider, model and look. Anything not set follows the app.">
      {!projects.length && <SettingsEmptyRow icon={FolderCog} title="No projects yet" detail="Add one from the sidebar to give it its own settings." />}
      {projects.map((project) => (
        <SettingRow key={project.id} id={`projects.project.${project.id}`} label={<>{project.name}{project.id === activeProjectId && <span className="set-inline-note"> · Open now</span>}</>}
          description={<span className="set-path-text" title={project.path}>{project.path}</span>}
          value={projectSettingsSummary(project)} onOpen={() => onOpen(project.id)} />
      ))}
    </SettingsGroup>
  );
}

/**
 * One project's settings (a sub-page of Projects). Its new threads can start
 * with their own provider and model, and the app can take on its own look
 * while it is open. Removing the overrides puts it back on the app defaults.
 */
export function ProjectSettingsPage({ project, projects, activeProjectId, settings, catalogs, modelFavorites, onToggleModelFavorite, onDiscoverOpenRouterModels, onProjects, onThemePreview, onEffortSliderPreview, onChatFontPreview, active }: {
  project: Project;
  projects: Project[];
  activeProjectId: string | null;
  settings: AppSettings;
  catalogs: ModelCatalogs;
  modelFavorites: ModelFavorites;
  onToggleModelFavorite?: (provider: Provider, model: string) => void;
  onDiscoverOpenRouterModels?: (query: string) => void;
  onProjects: (value: Project[]) => void;
  onThemePreview: (theme: ThemeId) => void;
  onEffortSliderPreview: (style: EffortSliderStyle) => void;
  onChatFontPreview: (font: ChatFont) => void;
  active: boolean;
}) {
  const customFonts = useCustomFonts();
  const customThemes = useCustomThemes();
  useCustomFontFaces(customFonts, active);
  const defaults = project.overrides?.defaults;
  const isActive = project.id === activeProjectId;

  const setDefaults = (update: (defaults: ProjectDefaults) => ProjectDefaults) => {
    onProjects(projects.map((entry) => {
      if (entry.id !== project.id || !entry.overrides?.defaults) return entry;
      return { ...entry, overrides: { ...(entry.overrides ?? {}), defaults: update(entry.overrides.defaults) } };
    }));
  };
  const addOverrides = () => {
    const options = modelOptionsForProvider(settings.provider, settings.model, catalogs);
    const model = options.find((option) => option.value === settings.model && !option.disabled)?.value
      ?? options.find((option) => !option.disabled)?.value ?? "";
    onProjects(projects.map((entry) => entry.id === project.id
      ? { ...entry, overrides: { ...(entry.overrides ?? {}), defaults: { provider: settings.provider, model } } }
      : entry));
  };
  const removeOverrides = async () => {
    if (!await confirmDialog(`Use the app defaults for “${project.name}”?\n\nIts own provider, model and look are removed. The project itself stays in Mythra Code.`, { confirmLabel: "Use app defaults", tone: "danger" })) return;
    onProjects(projects.map((entry) => {
      if (entry.id !== project.id || !entry.overrides?.defaults) return entry;
      const overrides = { ...(entry.overrides ?? {}) };
      delete overrides.defaults;
      return { ...entry, overrides: Object.keys(overrides).length ? overrides : undefined };
    }));
    if (isActive) {
      onThemePreview(settings.theme);
      onEffortSliderPreview(settings.effortSlider);
      onChatFontPreview(settings.chatFont);
    }
  };

  if (!defaults) {
    return (
      <SettingsGroup title="New threads">
        <SettingsEmptyRow icon={FolderCog} title="Uses the app defaults"
          detail={`New threads in ${project.name} start with ${settings.provider === "openai_custom" ? "the gateway" : "your default provider"} and the app’s look.`}
          action={<Button size="sm" onClick={addOverrides}>Give it its own defaults</Button>} />
      </SettingsGroup>
    );
  }

  const themeOptions: AppSelectOption[] = [
    { value: "", label: "Use app theme", detail: themeSettingName(settings.theme, customThemes), icon: <Palette size={14} /> },
    ...THEMES.map((theme) => ({
      value: theme.id, label: theme.name, detail: theme.description,
      icon: <span className="project-theme-swatch" style={{ background: theme.swatches[0] }}><i style={{ background: theme.swatches[2] }} /></span>,
    })),
    ...customThemes.themes.map((record) => {
      const spec = headSpec(record);
      return {
        value: `custom:${record.id}`, label: spec.name, detail: spec.description || "Custom theme", keywords: "custom",
        icon: <span className="project-theme-swatch" style={{ background: "var(--panel-3)" }}><i style={{ background: "var(--accent)" }} /></span>,
      };
    }),
  ];
  const effortOptions: AppSelectOption[] = [
    { value: "", label: "Use app slider", detail: EFFORT_SLIDER_STYLES.find((style) => style.id === settings.effortSlider)?.name ?? settings.effortSlider, icon: <RotateCcw size={14} /> },
    ...EFFORT_SLIDER_STYLES.map((style) => ({ value: style.id, label: style.name, detail: style.description, icon: <span className={`project-effort-swatch ${style.id}`}><i /><b /></span> })),
  ];
  const fontOptions: AppSelectOption[] = [
    { value: "", label: "Use app font", detail: chatFontName(settings.chatFont, customFonts), icon: <RotateCcw size={14} /> },
    ...chatFontOptions(customFonts),
  ];
  // A removed per-device font uses the interface fallback while keeping the
  // stored override until a replacement is chosen.
  const selectedFont = defaults.chatFont && !fontOptions.some((option) => option.value === defaults.chatFont) ? "system" : defaults.chatFont ?? "";
  const modelOptions = modelOptionsForProvider(defaults.provider, defaults.model, catalogs);
  const selectedDisplay = savedClaudeModelDisplay(defaults.provider, defaults.model, catalogs);
  const setProvider = (provider: Provider) => {
    const options = modelOptionsForProvider(provider, "", catalogs);
    const model = provider === defaults.provider ? defaults.model : (options.find((option) => !option.disabled)?.value ?? "");
    setDefaults((current) => ({ ...current, provider, model }));
  };
  const setOptional = <K extends "theme" | "effortSlider" | "chatFont">(key: K, value: string) => {
    setDefaults((current) => {
      const next = { ...current };
      if (value) (next as Record<string, unknown>)[key] = value;
      else delete next[key];
      return next;
    });
  };

  return <>
    <SettingsGroup title="New threads" note="Threads already started keep what they were using.">
      <SettingRow label="Provider" control={<AppSelectMenu portal value={defaults.provider} options={PROVIDER_OPTIONS} ariaLabel={`Default provider for ${project.name}`} onChange={(value) => setProvider(value as Provider)} />} />
      <SettingRow label="Model" description={!defaults.model ? <span className="set-warning-text" role="alert">Choose a model so these settings can be saved.</span> : undefined}
        control={<AppSelectMenu portal value={defaults.model} options={modelOptions} selectedDisplay={selectedDisplay} ariaLabel={`Default model for ${project.name}`} placeholder="Choose a model…"
          searchable={modelOptions.length > 8 || defaults.provider === "openrouter" || defaults.provider === "lmstudio" || defaults.provider === "cursor"}
          favorites={favoriteModels(modelFavorites, defaults.provider)}
          {...(onToggleModelFavorite ? { onToggleFavorite: (model: string) => onToggleModelFavorite(defaults.provider, model) } : {})}
          {...(defaults.provider === "openrouter" && onDiscoverOpenRouterModels ? { onSearch: onDiscoverOpenRouterModels } : {})}
          emptyMessage={defaults.provider === "lmstudio" ? "Connect LM Studio and refresh its catalog first." : "No models are available for this provider right now."}
          onChange={(model) => setDefaults((current) => ({ ...current, model }))} />} />
    </SettingsGroup>
    <SettingsGroup title="Look while it’s open">
      <SettingRow label="Theme" control={<AppSelectMenu portal value={defaults.theme ?? ""} options={themeOptions} ariaLabel={`App theme for ${project.name}`}
        onChange={(value) => { setOptional("theme", value); if (isActive) onThemePreview((value || settings.theme) as ThemeId); }} />} />
      <SettingRow label="Effort slider" control={<AppSelectMenu portal value={defaults.effortSlider ?? ""} options={effortOptions} ariaLabel={`Effort slider for ${project.name}`}
        onChange={(value) => { setOptional("effortSlider", value); if (isActive) onEffortSliderPreview((value || settings.effortSlider) as EffortSliderStyle); }} />} />
      <SettingRow label="Chat font" control={<AppSelectMenu portal value={selectedFont} options={fontOptions} ariaLabel={`Chat font for ${project.name}`}
        onChange={(value) => { setOptional("chatFont", value); if (isActive) onChatFontPreview((value || settings.chatFont) as ChatFont); }} />} />
    </SettingsGroup>
    <SettingsGroup>
      <SettingRow danger label="Use app defaults" description="Removes this project’s own provider, model and look."
        control={<Button size="sm" variant="danger" icon={Trash2} onClick={() => void removeOverrides()}>Use app defaults</Button>} />
    </SettingsGroup>
  </>;
}

import { AppSelectMenu, type AppSelectOption } from "../AppSelectMenu";
import { ProviderLogo } from "../BrandLogos";
import { Button } from "../ui/Button";
import { SettingInfo } from "../SettingsBits";
import { SettingRow, SettingsGroup } from "./SettingRow";
import { PROVIDER_LABELS, PROVIDER_OPTIONS, modelOptionsForProvider, providerReady, type ModelCatalogs } from "./settingsModels";
import { OPENAI_CUSTOM_NO_MODELS } from "../../lib/openaiCustom";
import { resolveThreadTitleModel } from "../../lib/threadTitles";
import type { ChildAgentReadiness } from "../../lib/childAgents";
import type { AppSettings, Provider } from "../../types";

/** The value shown on General's "Automatic thread titles" row. */
export function threadTitlesSummary(settings: AppSettings): string {
  if (!settings.automaticThreadTitles) return "Off";
  return `On · ${PROVIDER_LABELS[settings.threadTitleProvider]}`;
}

/**
 * General → Automatic thread titles. One small turn on whichever provider is
 * chosen here, so naming never drags a second subscription in. Everything
 * edits the draft only: no catalog is fetched and no provider is contacted.
 */
export function ThreadTitlesPage({ settings, catalogs, readiness, onChange, onAccounts }: {
  settings: AppSettings;
  catalogs: ModelCatalogs;
  readiness: ChildAgentReadiness;
  onChange: (settings: AppSettings) => void;
  onAccounts: () => void;
}) {
  const provider = settings.threadTitleProvider;
  const model = settings.threadTitleModel;
  const catalog = modelOptionsForProvider(provider, model, catalogs);
  const lunaId = resolveThreadTitleModel("openai", "", { openai: catalogs.runtimeModels.map((entry) => ({ id: entry.id, label: entry.id })) });
  const luna = provider === "openai" && lunaId ? { id: lunaId, fromCatalog: catalogs.runtimeModels.length > 0 } : null;
  const hasCatalog = modelOptionsForProvider(provider, "", catalogs).length > 0;
  // Only OpenAI has a default that needs no choosing; elsewhere an empty
  // model means nothing to run, so the blank option doesn't exist.
  const options: AppSelectOption[] = provider === "openai"
    ? [{
        value: "",
        label: "Luna (automatic)",
        detail: luna
          ? luna.fromCatalog ? `Newest in your account · ${catalog.find((entry) => entry.value === luna.id)?.label ?? "Luna"}` : "Newest Luna, once your models load"
          : "No Luna model in your account. Choose another",
        icon: <ProviderLogo provider="openai" size={15} />,
      }, ...catalog]
    : catalog;
  const ready = providerReady(provider, readiness);
  const missingModel = provider !== "openai" && !model.trim();
  const noLuna = provider === "openai" && !model && !luna;
  const enabled = settings.automaticThreadTitles;

  const switchProvider = (next: Provider) => {
    if (next === provider) return;
    // Land on something this provider can actually run.
    const fresh = modelOptionsForProvider(next, "", catalogs);
    const nextModel = next === "openai" ? "" : (fresh.find((option) => !option.disabled)?.value ?? "");
    onChange({ ...settings, threadTitleProvider: next, threadTitleModel: nextModel });
  };

  const problem = !enabled ? null
    : !ready ? `${PROVIDER_LABELS[provider]} isn’t connected, so new threads keep their usual names until it is.`
      : missingModel ? "Choose a model, or new threads keep their usual names."
        : noLuna ? "Your account lists no Luna model. Choose one, or new threads keep their usual names." : null;

  return <>
    <SettingsGroup>
      <SettingRow id="general.automatic-thread-titles" label="Automatic thread titles"
        description={<>Names each new thread from your first message. <SettingInfo label="How automatic thread titles work">That first message goes to the provider chosen here, even when the thread itself runs on another one, and uses that provider&rsquo;s plan or credits. Nothing is kept as a chat, and a title you write yourself is never replaced.</SettingInfo></>}
        toggle={{ checked: enabled, onChange: (checked) => onChange({ ...settings, automaticThreadTitles: checked }) }} />
    </SettingsGroup>
    {enabled && <SettingsGroup title="Model">
      <SettingRow label="Provider" 
        control={<AppSelectMenu portal value={provider} options={PROVIDER_OPTIONS} ariaLabel="Thread title provider" onChange={(value) => switchProvider(value as Provider)} />} />
      <SettingRow label="Model" 
        control={<AppSelectMenu portal value={model} options={options} ariaLabel="Thread title model" placeholder="Choose a model…" 
          searchable={options.length > 8 || provider === "openrouter" || provider === "lmstudio"}
          emptyMessage={provider === "lmstudio" ? "Connect LM Studio and refresh its catalog first." : provider === "openai_custom" ? OPENAI_CUSTOM_NO_MODELS : "No models are available for this provider right now."}
          onChange={(value) => onChange({ ...settings, threadTitleModel: value })} />} />
      {/* No catalog is not a dead end: the id can be typed. */}
      {!hasCatalog && <SettingRow label="Model ID" description={<>Type the model’s ID, since no models are listed. {!problem && <Button size="sm" variant="link" onClick={onAccounts}>Check Models &amp; accounts</Button>}</>} 
        control={<input className="set-input" aria-label="Thread title model ID" maxLength={160} value={model} placeholder="vendor/model-name" spellCheck={false} 
          onChange={(event) => onChange({ ...settings, threadTitleModel: event.target.value })} />} />}
      {problem && <div className="set-row-message is-attention" role="status">
        <span>{problem}</span>
        {(!ready || !hasCatalog) && <Button size="sm" variant="link" onClick={onAccounts}>Open Models &amp; accounts</Button>}
      </div>}
    </SettingsGroup>}
  </>;
}

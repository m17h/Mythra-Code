// The look and the default model: the few things people set first. Mode and accent are Settings ›
// Appearance's; the model is the top favorite (decisions/0017, F13), so the picker shows the same one.
import { FAVORITE_MODELS_MAX, type FavoriteModel, findModel } from "@mythra/protocol";
import { type KeyboardEvent, useSyncExternalStore } from "react";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useModels } from "../composer/useModels.ts";
import { useProviders } from "../data/hooks.ts";
import { startingModel } from "../model-picker/defaults.ts";
import { type ModelRef, same } from "../model-picker/favorites.ts";
import { ModelPopover } from "../model-picker/ModelPopover.tsx";
import { Preview, Swatches } from "../settings/Appearance.tsx";
import { type Settings, useEngineSettings } from "../settings/data.ts";
import { UsageCountsSetup } from "../settings/Privacy.tsx";
import { Group, Problem, Row, SelectOpener } from "../settings/parts.tsx";
import { useQueuedSetting } from "../settings/useQueuedSetting.ts";
import { MODES } from "../theme/appearance.ts";
import { getAppearance, setAppearance, subscribeAppearance } from "../theme/persist.ts";
import { Button } from "../ui/Button.tsx";
import { useFlow } from "./flow.ts";
import styles from "./Onboarding.module.css";
import { Actions, Head } from "./parts.tsx";

const NONE: readonly ModelRef[] = [];
const favorites = (s: Settings | null): readonly ModelRef[] => s?.favoriteModels ?? NONE;

export function LookStep({ current }: { current: boolean }) {
  const { next } = useFlow();
  const { mode, accent } = useSyncExternalStore(subscribeAppearance, getAppearance);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const other = MODES.find((m) => m !== mode);
    if (!other) return;
    setAppearance({ mode: other });
    e.currentTarget.querySelector<HTMLElement>(`[data-mode-card="${other}"]`)?.focus();
  };
  return (
    <div className={styles.inner}>
      <Head
        title="Make it yours"
        lead="Changes show as you make them. There's more in Settings › Appearance."
      />
      <div role="radiogroup" aria-label="Mode" className={styles.modes} onKeyDown={onKey}>
        {MODES.map((m) => (
          // biome-ignore lint/a11y/useSemanticElements: a picture card is a button in a radiogroup
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={m === mode}
            tabIndex={m === mode ? 0 : -1}
            data-mode-card={m}
            className={styles.mode}
            onClick={() => setAppearance({ mode: m })}
          >
            <span className={styles.modePicture}>
              <Preview mode={m} untagged />
            </span>
            {m === "light" ? "Light" : "Dark"}
          </button>
        ))}
      </div>
      <Group>
        <Row title="Accent" desc="Marks what needs you.">
          <Swatches value={accent} />
        </Row>
        <DefaultModel />
      </Group>
      <UsageCountsSetup />
      <Actions current={current}>
        <Button variant="key" size="lg" data-primary="" onClick={next}>
          Continue
        </Button>
      </Actions>
    </div>
  );
}

function DefaultModel() {
  const { settings } = useEngineSettings();
  const { providers } = useProviders();
  const list = [...providers.values()].filter((p) => p.id !== "unknown");
  const models = useModels(list.map((p) => String(p.id)));
  const saved = useQueuedSetting<readonly ModelRef[]>(favorites, (all) => ({
    favoriteModels: all as FavoriteModel[],
  }));
  const at = startingModel({
    project: undefined,
    favorites: saved.value,
    providers: list,
    models,
    settings,
  });
  const provider = list.find((p) => p.id === at.provider);
  if (provider?.status !== "ready" || !at.model) return null;
  const value = { provider: String(provider.id), model: at.model };
  const name = findModel(models.get(value.provider), at.model)?.label ?? at.model;
  const pick = (ref: ModelRef) =>
    saved.save([ref, ...saved.value.filter((f) => !same(f, ref))].slice(0, FAVORITE_MODELS_MAX));
  return (
    <Row
      title="Default model"
      desc={
        <>
          New threads start with it. One you pick goes to the top of your favorites.
          <Problem>{saved.error}</Problem>
        </>
      }
    >
      <ModelPopover
        label="Default model"
        align="end"
        disabled={!saved.canSave}
        providers={list}
        models={models}
        value={value}
        onPick={(p) => pick({ provider: String(p.provider), model: p.model })}
        opener={(props) => (
          <SelectOpener props={props} label={`Default model: ${name}`}>
            <ProviderLogo provider={provider} />
            {name}
          </SelectOpener>
        )}
      />
    </Row>
  );
}

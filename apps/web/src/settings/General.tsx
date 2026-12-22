// Settings › General (round 3.2 l-settings-general, m-title-model): what closing the window does
// (M3.23), generated thread titles and who writes them (M3.22), notifications (M2.12), whether
// limits show what's left or what's used (M3.37), the user guide (M7.7) and app updates (M7.5).
import {
  DEFAULT_TITLE_SETTINGS,
  DEFAULT_WINDOW_CLOSE,
  type ProviderId,
  type TitleSettings,
  type WindowCloseBehavior,
} from "@mythra/protocol";
import { useState } from "react";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { useProviders } from "../data/hooks.ts";
import { errorText } from "../drawer/data.ts";
import { openGuide } from "../frame/guide.ts";
import { Button } from "../ui/Button.tsx";
import { Segmented } from "../ui/Field.tsx";
import {
  Picker,
  PickerFoot,
  PickerItem,
  PickerSection,
  PickerSeparator,
} from "../ui/Picker/index.ts";
import { useUsageShow } from "../usage/data.ts";
import {
  type Settings,
  type TitleProvider,
  useEngineSettings,
  useSettingsWrite,
  useTitleModels,
} from "./data.ts";
import g from "./General.module.css";
import { Choices, Group, Problem, Row, SectionHead, SelectOpener, Switch } from "./parts.tsx";
import styles from "./Settings.module.css";
import { UpdatesGroup } from "./Updates.tsx";

const CLOSE_OPTIONS = [
  {
    value: "quit",
    title: "Quit Mythra Code",
    tag: "Default",
    desc: "Closes the app. If agents are working, Mythra asks before it stops them, and they show as interrupted next time.",
  },
  {
    value: "tray",
    title: "Keep running in the tray",
    desc: "Agents keep working with the window closed. Open it again or quit from the tray icon.",
  },
] as const satisfies readonly {
  value: WindowCloseBehavior;
  title: string;
  desc: string;
  tag?: string;
}[];

function closeValue(settings: Settings | null): WindowCloseBehavior {
  const v = settings?.window?.onClose;
  return v === "quit" || v === "tray" ? v : DEFAULT_WINDOW_CLOSE;
}

function WindowGroup({ settings }: { settings: Settings | null }) {
  const w = useSettingsWrite<WindowCloseBehavior>(settings);
  const value = w.shown(closeValue(settings));
  return (
    <Group title="Window">
      <div className={styles.col}>
        <div className={styles.rowTitle}>When I close the window</div>
        <Choices
          label="When I close the window"
          value={value}
          options={CLOSE_OPTIONS}
          disabled={w.disabled}
          onChange={(v) => v !== value && void w.write(v, { window: { onClose: v } })}
        />
        <Problem>{w.error}</Problem>
      </div>
    </Group>
  );
}

type TitleModel = Pick<TitleSettings, "provider" | "model">;
const AUTO: TitleModel = { provider: null, model: null };
const same = (a: TitleModel, b: TitleModel) => a.provider === b.provider && a.model === b.model;

function titleSettings(settings: Settings | null): TitleSettings {
  const t = settings?.titles;
  if (!t) return DEFAULT_TITLE_SETTINGS;
  return {
    enabled: t.enabled !== false,
    provider: (t.provider ?? null) as TitleSettings["provider"],
    model: t.model ?? null,
  };
}

const modelLabel = (list: readonly TitleProvider[] | undefined, v: TitleModel) =>
  list?.find((p) => p.provider === v.provider)?.models.find((m) => m.id === v.model)?.label ??
  v.model ??
  "";

/** A provider's product name as its adapter reports it ("Claude Code"), never its id. */
function useProviderNames(): (id: ProviderId) => string {
  const { providers } = useProviders();
  return (id) => providerName(providers.get(id) ?? { id });
}

/** "Haiku 5.5 for Claude Code threads, gpt-6.3-mini for Codex threads." */
function autoSummary(
  list: readonly TitleProvider[] | undefined,
  nameOf: (id: ProviderId) => string,
): string {
  const parts = (list ?? [])
    .filter((p) => p.suggested)
    .map((p) => {
      const label = p.models.find((m) => m.id === p.suggested)?.label ?? p.suggested;
      return `${label} for ${nameOf(p.provider)} threads`;
    });
  return parts.length
    ? `${parts.join(", ")}.`
    : "The thread's own provider, with its smallest model.";
}

function TitleModelPicker({
  value,
  list,
  error,
  disabled,
  onChange,
}: {
  value: TitleModel;
  list: readonly TitleProvider[] | undefined;
  error: string | undefined;
  disabled: boolean;
  onChange: (v: TitleModel) => void;
}) {
  const { providers } = useProviders();
  const nameOf = useProviderNames();
  const auto = value.provider === null;
  const name = auto ? "Same provider as the thread" : modelLabel(list, value);
  return (
    <Picker
      label="Who writes thread titles"
      align="end"
      disabled={disabled}
      opener={(props) => (
        <SelectOpener props={props} label={`Titles written by: ${name}`}>
          {auto ? (
            <span className={styles.logoPair}>
              {(list ?? []).map((p) => (
                <ProviderLogo key={p.provider} provider={{ id: p.provider }} />
              ))}
            </span>
          ) : (
            <ProviderLogo provider={{ id: value.provider as ProviderId }} />
          )}
          {name}
        </SelectOpener>
      )}
    >
      <PickerItem checked={auto} sub="Default" onSelect={() => onChange(AUTO)}>
        {/* Two logos don't fit the one-logo icon slot, so they lead the label instead. */}
        <span className={`${styles.logoPair} ${g.pairInLabel}`}>
          {(list ?? []).map((p) => (
            <ProviderLogo key={p.provider} provider={{ id: p.provider }} />
          ))}
        </span>
        Same provider as the thread
      </PickerItem>
      <PickerFoot>{autoSummary(list, nameOf)}</PickerFoot>
      {(list ?? []).map((p) => {
        const info = providers.get(p.provider);
        const account = info?.auth.label;
        return (
          <div key={p.provider}>
            <PickerSeparator />
            <PickerSection
              label={account ? `${nameOf(p.provider)} · ${account}` : nameOf(p.provider)}
            >
              {p.models.map((m) => (
                <PickerItem
                  key={m.id}
                  checked={!auto && value.provider === p.provider && value.model === m.id}
                  icon={<ProviderLogo provider={{ id: p.provider }} />}
                  sub={m.id === p.suggested ? "cheapest" : undefined}
                  onSelect={() => onChange({ provider: p.provider, model: m.id })}
                >
                  {m.label}
                </PickerItem>
              ))}
            </PickerSection>
          </div>
        );
      })}
      {error && <PickerFoot>Couldn't list the models: {error}</PickerFoot>}
      {list && !list.length && (
        <PickerFoot>
          No provider can write titles right now. Sign in to Claude Code or Codex.
        </PickerFoot>
      )}
      <PickerFoot>Titles go through your own plan or key, like any other call.</PickerFoot>
    </Picker>
  );
}

function TitlesGroup({ settings }: { settings: Settings | null }) {
  const engine = titleSettings(settings);
  const on = useSettingsWrite<boolean>(settings);
  const who = useSettingsWrite<TitleModel>(settings);
  const models = useTitleModels();
  const nameOf = useProviderNames();
  const enabled = on.shown(engine.enabled);
  const value = who.shown({ provider: engine.provider, model: engine.model });
  const fixedMissing =
    value.provider !== null &&
    models.providers !== undefined &&
    !models.providers.some(
      (p) => p.provider === value.provider && p.models.some((m) => m.id === value.model),
    );
  const desc =
    value.provider === null
      ? autoSummary(models.providers, nameOf)
      : fixedMissing
        ? `${modelLabel(models.providers, value)} can't write titles right now, so new threads keep their first message as the title.`
        : "For every thread, through your own plan or key.";
  return (
    <Group title="Thread titles">
      <Row
        title="Name new threads for me"
        desc="After your first message, a small, fast model writes a short title. A title you've edited is never replaced."
      >
        <Switch
          checked={enabled}
          label="Name new threads for me"
          disabled={on.disabled}
          onChange={(next) => void on.write(next, { titles: { enabled: next } })}
        />
      </Row>
      <Row
        title="Written by"
        desc={
          <>
            {desc}
            <Problem>{who.error ?? on.error}</Problem>
          </>
        }
        disabled={!enabled}
      >
        <TitleModelPicker
          value={value}
          list={models.providers}
          error={models.error}
          disabled={!enabled || who.disabled}
          onChange={(v) => !same(v, value) && void who.write(v, { titles: v })}
        />
      </Row>
      <div className={g.example} aria-disabled={!enabled || undefined}>
        <span className={g.exLabel}>For example</span>
        <span className={g.exAsk}>
          “Held queue entries are lost when the engine restarts. Persist them and replay them on
          boot.”
        </span>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" className={g.exArrow}>
          <path
            d="M3 8h10M8.75 3.75 13 8l-4.25 4.25"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className={g.exOut}>
          {enabled
            ? "Queue entries survive an engine restart"
            : "Held queue entries are lost when the en…"}
        </span>
      </div>
    </Group>
  );
}

function NotificationsGroup({ settings }: { settings: Settings | null }) {
  const w = useSettingsWrite<boolean>(settings);
  const enabled = w.shown(settings?.notifications?.enabled !== false);
  return (
    <Group title="Notifications">
      <Row
        title="Notify me when something is waiting on me"
        desc={
          <>
            Questions, approvals, failed checks and finished work. Not every message.
            <Problem>{w.error}</Problem>
          </>
        }
      >
        <Switch
          checked={enabled}
          label="Notify me when something is waiting on me"
          disabled={w.disabled}
          onChange={(next) => void w.write(next, { notifications: { enabled: next } })}
        />
      </Row>
    </Group>
  );
}

const SHOW_OPTIONS = [
  { value: "remaining", label: "Remaining" },
  { value: "used", label: "Used" },
] as const;

/** The same saved choice as the Usage page's toggle (`settings.usage.show`). */
function UsageGroup() {
  const choice = useUsageShow();
  return (
    <Group title="Usage">
      <Row
        title="Show limits as"
        desc={
          <>
            Plan windows, credits and spending limits, on the Usage page and wherever a limit shows.
            Warnings come at the same point either way.
            <Problem>{choice.error}</Problem>
          </>
        }
      >
        <Segmented
          label="Show limits as"
          options={SHOW_OPTIONS}
          value={choice.show}
          disabled={choice.disabled}
          onChange={choice.set}
        />
      </Row>
    </Group>
  );
}

function HelpGroup() {
  const [problem, setProblem] = useState<string>();
  const open = () => {
    setProblem(undefined);
    openGuide().catch((err: unknown) => setProblem(errorText(err)));
  };
  return (
    <Group title="Help">
      <Row
        title="User guide"
        desc={
          <>
            Short pages on using Mythra Code. They open in your browser.
            <Problem>{problem}</Problem>
          </>
        }
      >
        <Button onClick={open}>Open user guide</Button>
      </Row>
    </Group>
  );
}

export function General() {
  const { settings } = useEngineSettings();
  return (
    <>
      <SectionHead
        title="General"
        sub="What closing the window does, how new threads get their names, what Mythra tells you, and how limits read."
      />
      <WindowGroup settings={settings} />
      <TitlesGroup settings={settings} />
      <NotificationsGroup settings={settings} />
      <UsageGroup />
      <HelpGroup />
      <UpdatesGroup />
    </>
  );
}

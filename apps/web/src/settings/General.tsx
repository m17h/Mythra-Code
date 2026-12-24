// Settings › General (round 3.2 l-settings-general, m-title-model): what closing the window does
// (M3.23), generated thread titles and who writes them (M3.22), notifications (M2.12), whether
// limits show what's left or what's used (M3.37), and the user guide (M7.7).
import {
  DEFAULT_TITLE_SETTINGS,
  DEFAULT_WINDOW_CLOSE,
  type ProviderId,
  type TitleSettings,
  type WindowCloseBehavior,
} from "@mythra/protocol";
import { useState } from "react";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useProviders } from "../data/hooks.ts";
import { errorText } from "../drawer/data.ts";
import { openGuide } from "../frame/guide.ts";
import { useSidebarPref } from "../frame/state.tsx";
import { ModelPopover } from "../model-picker/ModelPopover.tsx";
import { openSetupAgain, openTour } from "../onboarding/progress.ts";
import { Button } from "../ui/Button.tsx";
import { Segmented } from "../ui/Field.tsx";
import { Icon } from "../ui/Icon.tsx";
import { TRAY } from "../ui/keys.ts";
import { Switch } from "../ui/Switch.tsx";
import { useUsageShow } from "../usage/data.ts";
import {
  type Settings,
  type TitleModels,
  type TitleProvider,
  useEngineSettings,
  useSettingsWrite,
  useTitleModels,
} from "./data.ts";
import g from "./General.module.css";
import { Choices, Group, Problem, Row, SectionHead, SelectOpener } from "./parts.tsx";
import styles from "./Settings.module.css";

const CLOSE_OPTIONS = [
  {
    value: "quit",
    title: "Quit Mythra Code",
    tag: "Default",
    desc: "Closes the app. If agents are working, Mythra first asks whether to leave them running or stop them.",
  },
  {
    value: "tray",
    title: `Keep running in the ${TRAY}`,
    desc: `Agents keep working with the window closed. Open it again or quit from the ${TRAY} icon.`,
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

/** "Automatic · GPT-6 Luna", "Automatic · Off"; no more than "Automatic" until the engine says. */
function autoLabel(list: TitleModels | undefined): string {
  if (!list) return "Automatic";
  return `Automatic · ${list.automatic ? modelLabel(list.providers, list.automatic) : "Off"}`;
}

/** Why it's that model, or why there's none. */
function autoWhy(list: TitleModels | undefined): string {
  if (list && !list.automatic) {
    return "Off for now: titles need GPT Luna in Codex, or Haiku in Claude Code. They start once one is ready.";
  }
  return "The newest GPT Luna when Codex is ready, otherwise the newest Haiku from Claude Code.";
}

function TitleModelPicker({
  value,
  list,
  error,
  disabled,
  onChange,
}: {
  value: TitleModel;
  list: TitleModels | undefined;
  error: string | undefined;
  disabled: boolean;
  onChange: (v: TitleModel) => void;
}) {
  const { providers } = useProviders();
  const auto = value.provider === null;
  const name = auto ? autoLabel(list) : modelLabel(list?.providers, value);
  const writers = list?.providers ?? [];
  // Only the providers that can write titles, with the models the engine offers for it.
  const offered = writers.flatMap((p) => providers.get(p.provider) ?? []);
  const models = new Map(writers.map((p) => [String(p.provider), p.models]));
  const logo = (id: ProviderId | null | undefined) =>
    id ? <ProviderLogo provider={providers.get(id) ?? { id }} /> : undefined;
  return (
    <ModelPopover
      label="Who writes thread titles"
      align="end"
      disabled={disabled}
      providers={offered}
      models={models}
      value={
        value.provider && value.model ? { provider: value.provider, model: value.model } : null
      }
      onPick={(p) => onChange({ provider: p.provider as ProviderId, model: p.model })}
      inherit={{
        label: autoLabel(list),
        icon: logo(list?.automatic?.provider),
        sub: "Recommended",
        note: autoWhy(list),
        checked: auto,
        onPick: () => onChange(AUTO),
      }}
      note={(ref) =>
        writers.find((p) => p.provider === ref.provider)?.suggested === ref.model
          ? "cheapest"
          : undefined
      }
      foot={
        error
          ? `Couldn't list the models: ${error}`
          : list && !writers.length
            ? "No provider can write titles right now. Sign in to Claude Code or Codex."
            : "Titles go through your own plan or key, like any other call."
      }
      opener={(props) => (
        <SelectOpener props={props} label={`Titles written by: ${name}`}>
          {logo(auto ? list?.automatic?.provider : value.provider)}
          {name}
        </SelectOpener>
      )}
    />
  );
}

function TitlesGroup({ settings }: { settings: Settings | null }) {
  const engine = titleSettings(settings);
  const on = useSettingsWrite<boolean>(settings);
  const who = useSettingsWrite<TitleModel>(settings);
  const { list, error } = useTitleModels();
  const { providers } = useProviders();
  const enabled = on.shown(engine.enabled);
  const saved = who.shown({ provider: engine.provider, model: engine.model });
  // A provider saved without a model uses its cheapest one.
  const cheapest = list?.providers.find((p) => p.provider === saved.provider)?.suggested ?? null;
  const value = { ...saved, model: saved.model ?? cheapest };
  const auto = value.provider === null;
  const by = auto ? (list?.automatic ?? null) : value;
  const missing =
    !auto &&
    list !== undefined &&
    !list.providers.some(
      (p) => p.provider === value.provider && p.models.some((m) => m.id === value.model),
    );
  // Automatic crosses providers, so a thread on a plan may get its title from a key: say so.
  const onKey = by?.provider && providers.get(by.provider)?.auth.billing === "apiKey";
  const desc = missing
    ? `${modelLabel(list.providers, value)} can't write titles right now, so new threads keep their first message as the title.`
    : [
        auto ? autoWhy(list) : "For every thread, through your own plan or key.",
        ...(onKey ? ["Billed to your API key."] : []),
      ].join(" ");
  const writes = enabled && !missing && !(auto && list && !list.automatic);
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
          list={list}
          error={error}
          disabled={!enabled || who.disabled}
          onChange={(v) => !same(v, value) && void who.write(v, { titles: v })}
        />
      </Row>
      <div className={g.example} aria-disabled={!writes || undefined}>
        <span className={g.exLabel}>For example</span>
        <span className={g.exAsk}>
          “Held queue entries are lost when the engine restarts. Persist them and replay them on
          boot.”
        </span>
        <Icon name="arrow-right" size={14} className={g.exArrow} />
        <span className={g.exOut}>
          {writes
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

/** Kept with the sidebar's width and what's open, on this computer (frame/prefs.ts). */
function SidebarGroup() {
  const [on, set] = useSidebarPref("sidebarInbox");
  return (
    <Group title="Sidebar">
      <Row
        title="Use the sidebar as your inbox"
        desc="Threads that need you, or finished and you haven't looked yet, move to the top. Working ones fold away. The rest stay under their projects, and the Inbox page stays as it is."
      >
        <Switch checked={on} label="Use the sidebar as your inbox" onChange={set} />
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
      <Row title="Tour" desc="How Mythra Code works, in six pictures.">
        <Button onClick={openTour}>Take the tour</Button>
      </Row>
      <Row
        title="First-time setup"
        desc="Go through it again: agents, GitHub, a project and the look. It only changes what you change."
      >
        <Button onClick={openSetupAgain}>Open setup</Button>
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
        sub="What closing the window does, how new threads get their names, what Mythra tells you, how the sidebar works, and how limits read."
      />
      <WindowGroup settings={settings} />
      <TitlesGroup settings={settings} />
      <NotificationsGroup settings={settings} />
      <SidebarGroup />
      <UsageGroup />
      <HelpGroup />
    </>
  );
}

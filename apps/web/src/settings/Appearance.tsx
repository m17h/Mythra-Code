// Settings › Appearance (M3.20; round 3.2 views-config.js appearance()): mode, theme, accent, fonts,
// conversation text size, density and motion, each one attribute on <html> through setAppearance()
// (theme/persist.ts → applyAppearance()). Changes apply as they're made and are saved on this PC;
// the preview shows the same choices in both modes at once.
import { useSyncExternalStore } from "react";
import {
  ACCENTS,
  type Accent,
  type Appearance as AppearanceValue,
  CODE_FONTS,
  type CodeFont,
  DENSITIES,
  MODES,
  MOTIONS,
  TEXT_SIZES,
  type TextSize,
  THEMES,
  UI_FONTS,
  type UiFont,
} from "../theme/appearance.ts";
import { getAppearance, setAppearance, subscribeAppearance } from "../theme/persist.ts";
import { Segmented } from "../ui/Field.tsx";
import { Picker, PickerItem } from "../ui/Picker/index.ts";
import a from "./Appearance.module.css";
import { Group, Row, SectionHead, SelectOpener } from "./parts.tsx";
import styles from "./Settings.module.css";

const MODE_LABEL = { system: "System", light: "Light", dark: "Dark" } as const;
const THEME_LABEL = {
  mythra: "Mythra",
  warm: "Warm",
  slate: "Slate",
  contrast: "High contrast",
} as const;
const ACCENT_LABEL: Record<Accent, string> = {
  orange: "Orange",
  amber: "Amber",
  teal: "Teal",
  blue: "Blue",
  violet: "Violet",
  magenta: "Magenta",
  graphite: "Graphite",
};
const UI_FONT_LABEL: Record<UiFont, string> = {
  "segoe-var": "Segoe UI Variable",
  segoe: "Segoe UI",
  bahnschrift: "Bahnschrift",
};
const CODE_FONT_LABEL: Record<CodeFont, string> = {
  "cascadia-mono": "Cascadia Mono",
  "cascadia-code": "Cascadia Code",
  consolas: "Consolas",
  system: "System monospace",
};
const DENSITY_LABEL = { compact: "Compact", default: "Default", comfortable: "Roomy" } as const;
const MOTION_LABEL = { system: "System", full: "Full", reduced: "Reduced" } as const;

const options = <T extends string>(list: readonly T[], labels: Record<T, string>) =>
  list.map((value) => ({ value, label: labels[value] }));

function useAppearance(): AppearanceValue {
  return useSyncExternalStore(subscribeAppearance, getAppearance);
}

/** A small app in one mode: sidebar, a message, a reply, a request, the composer. */
function Preview({ mode }: { mode: "light" | "dark" }) {
  return (
    <div className={a.pvw} data-scope={mode} aria-hidden="true">
      <div className={a.side}>
        <div className={a.prow}>New thread</div>
        <div className={a.prow}>Inbox</div>
        <div className={`${a.prow} ${a.project}`}>mythra-code</div>
        <div className={`${a.prow} ${a.sel}`}>Queue entries survive a…</div>
        <div className={a.prow}>
          <span className={a.dot} />
          Benchmark tokenizer
        </div>
        <div className={a.prow}>Tray count includes chi…</div>
      </div>
      <div className={a.main}>
        <div className={a.bubble}>Persist held entries and replay them on boot.</div>
        <div className={a.prose}>
          Held entries only live in memory today. I now persist them in <code>store.ts</code> and
          replay them from <code>boot.ts</code>.
        </div>
        <div className={a.req}>
          <span className={a.dot} />
          <b>Opus</b> wants to run a command
          <div className={a.btns}>
            <span className={`${a.btn} ${a.key}`}>Allow once</span>
            <span className={a.btn}>Deny</span>
          </div>
        </div>
        <div className={a.cz}>
          <i />
        </div>
      </div>
      <span className={a.modeTag}>{mode === "light" ? "Light" : "Dark"}</span>
    </div>
  );
}

function ThemeCards({ value }: { value: AppearanceValue["theme"] }) {
  return (
    <div role="radiogroup" aria-label="Theme" className={a.themes}>
      {THEMES.map((t) => (
        // biome-ignore lint/a11y/useSemanticElements: a theme card is a button in a radiogroup
        <button
          key={t}
          type="button"
          role="radio"
          aria-checked={t === value}
          className={a.theme}
          onClick={() => setAppearance({ theme: t })}
        >
          <span className={a.sw} data-theme={t}>
            <span data-scope="light">
              <i />
              <b />
            </span>
            <span data-scope="dark">
              <i />
              <b />
            </span>
          </span>
          <span className={a.nm}>{THEME_LABEL[t]}</span>
        </button>
      ))}
    </div>
  );
}

function Swatches({ value }: { value: AppearanceValue["accent"] }) {
  return (
    <div role="radiogroup" aria-label="Accent" className={a.swatches}>
      {ACCENTS.map((c) => (
        // biome-ignore lint/a11y/useSemanticElements: a swatch is a button in a radiogroup
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={c === value}
          aria-label={ACCENT_LABEL[c]}
          data-tip={ACCENT_LABEL[c]}
          className={a.swatch}
          data-accent={c}
          onClick={() => setAppearance({ accent: c })}
        >
          {/* Any [data-scope] re-derives --accent from the swatch's hue, in the mode on screen. */}
          <i data-scope="auto" />
        </button>
      ))}
    </div>
  );
}

function FontPicker<T extends string>({
  label,
  list,
  labels,
  value,
  mono,
  onChange,
}: {
  label: string;
  list: readonly T[];
  labels: Record<T, string>;
  value: T;
  mono?: boolean;
  onChange: (v: T) => void;
}) {
  return (
    <Picker
      label={label}
      align="end"
      opener={(props) => (
        <SelectOpener props={props} label={`${label}: ${labels[value]}`} mono={mono}>
          {labels[value]}
        </SelectOpener>
      )}
    >
      {list.map((f) => (
        <PickerItem key={f} checked={f === value} onSelect={() => onChange(f)}>
          {labels[f]}
        </PickerItem>
      ))}
    </Picker>
  );
}

export function Appearance() {
  const ap = useAppearance();
  return (
    <>
      <SectionHead
        title="Appearance"
        sub="Changes apply as you make them. The preview shows both modes, so a theme works by day and by night."
      />
      <div className={a.preview}>
        <Preview mode="light" />
        <Preview mode="dark" />
      </div>
      <Group>
        <Row title="Mode" desc="System follows Windows, and changes when it does.">
          <Segmented
            label="Mode"
            options={options(MODES, MODE_LABEL)}
            value={ap.mode}
            onChange={(mode) => setAppearance({ mode })}
          />
        </Row>
        <div className={styles.col}>
          <div>
            <div className={styles.rowTitle}>Theme</div>
            <div className={styles.rowDesc}>
              Tints every surface. The text stays readable at the same contrast.
            </div>
          </div>
          <ThemeCards value={ap.theme} />
        </div>
        <Row
          title="Accent"
          desc="Marks what needs you: a waiting request, the Inbox count. Nothing else."
        >
          <Swatches value={ap.accent} />
        </Row>
        <Row title="Interface font">
          <FontPicker
            label="Interface font"
            list={UI_FONTS}
            labels={UI_FONT_LABEL}
            value={ap.uiFont}
            onChange={(uiFont) => setAppearance({ uiFont })}
          />
        </Row>
        <Row title="Code font">
          <FontPicker
            label="Code font"
            list={CODE_FONTS}
            labels={CODE_FONT_LABEL}
            value={ap.codeFont}
            mono
            onChange={(codeFont) => setAppearance({ codeFont })}
          />
        </Row>
        <Row
          title="Conversation text"
          desc="The size of messages and replies. Menus and lists keep theirs."
        >
          <div className={a.slider}>
            <input
              type="range"
              min={TEXT_SIZES[0]}
              max={TEXT_SIZES[TEXT_SIZES.length - 1]}
              step={1}
              value={ap.textSize}
              aria-label="Conversation text size"
              aria-valuetext={`${ap.textSize} pixels`}
              onChange={(e) => {
                const n = Number(e.currentTarget.value);
                if ((TEXT_SIZES as readonly number[]).includes(n)) {
                  setAppearance({ textSize: n as TextSize });
                }
              }}
            />
            <span className={a.num}>{ap.textSize} px</span>
          </div>
        </Row>
        <Row title="Density" desc="How tall rows and controls are.">
          <Segmented
            label="Density"
            options={options(DENSITIES, DENSITY_LABEL)}
            value={ap.density}
            onChange={(density) => setAppearance({ density })}
          />
        </Row>
        <Row title="Motion" desc="Reduced: nothing slides or scales. Changes fade quickly instead.">
          <Segmented
            label="Motion"
            options={options(MOTIONS, MOTION_LABEL)}
            value={ap.motion}
            onChange={(motion) => setAppearance({ motion })}
          />
        </Row>
      </Group>
    </>
  );
}

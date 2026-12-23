// Settings › Appearance (M3.20; round 3.2 views-config.js appearance()): mode, theme, accent, fonts,
// conversation text size, density and motion, each one hook on <html> through setAppearance()
// (theme/persist.ts → applyAppearance()). Changes apply as they're made and are saved on this PC;
// the preview shows the same choices in both modes at once.
import { useSyncExternalStore } from "react";
import {
  ACCENTS,
  type Accent,
  type Appearance as AppearanceValue,
  CHAT_FONTS,
  DENSITIES,
  MODES,
  MOTIONS,
  TEXT_SIZES,
  type TextSize,
  THEMES,
} from "../theme/appearance.ts";
import { FONT_IDS, FONTS, type FontId, fontStack } from "../theme/fonts.ts";
import { getAppearance, setAppearance, subscribeAppearance } from "../theme/persist.ts";
import { Segmented } from "../ui/Field.tsx";
import { Picker, PickerItem } from "../ui/Picker/index.ts";
import a from "./Appearance.module.css";
import { Group, Row, SectionHead, SelectOpener } from "./parts.tsx";
import styles from "./Settings.module.css";

const MODE_LABEL = { light: "Light", dark: "Dark" } as const;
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
const DENSITY_LABEL = { compact: "Compact", default: "Default", comfortable: "Roomy" } as const;
const MOTION_LABEL = { full: "Full", reduced: "Reduced" } as const;

const options = <T extends string>(list: readonly T[], labels: Record<T, string>) =>
  list.map((value) => ({ value, label: labels[value] }));

function useAppearance(): AppearanceValue {
  return useSyncExternalStore(subscribeAppearance, getAppearance);
}

/** A small app in one mode: sidebar, a message, a reply, a request, the composer. */
/** `untagged`: without its corner label, where the mode is named beside it. */
export function Preview({ mode, untagged }: { mode: "light" | "dark"; untagged?: boolean }) {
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
      {!untagged && <span className={a.modeTag}>{mode === "light" ? "Light" : "Dark"}</span>}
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

export function Swatches({ value }: { value: AppearanceValue["accent"] }) {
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

/** One font setting: the same list for each, every name in its own font, and a line in the choice. */
function FontRow<T extends FontId | "interface">({
  title,
  desc,
  sample,
  list,
  value,
  stack,
  onChange,
}: {
  title: string;
  desc: string;
  sample: string;
  list: readonly T[];
  value: T;
  /** The font-family in force, as applied to the app. */
  stack: string;
  onChange: (v: T) => void;
}) {
  const name = (f: FontId | "interface") =>
    f === "interface" ? "Same as interface" : FONTS[f].label;
  const face = (f: FontId | "interface") => (f === "interface" ? "var(--font-ui)" : fontStack(f));
  return (
    <Row
      title={title}
      desc={
        <>
          {desc}
          <div className={a.sample} style={{ fontFamily: stack }}>
            {sample}
          </div>
        </>
      }
    >
      <Picker
        label={title}
        align="end"
        opener={(props) => (
          <SelectOpener props={props} label={`${title}: ${name(value)}`}>
            <span style={{ fontFamily: face(value) }}>{name(value)}</span>
          </SelectOpener>
        )}
      >
        {list.map((f) => (
          <PickerItem key={f} checked={f === value} onSelect={() => onChange(f)}>
            <span style={{ fontFamily: face(f) }}>{name(f)}</span>
          </PickerItem>
        ))}
      </Picker>
    </Row>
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
        <Row title="Mode" desc="Stays as you set it, whatever mode the computer is in.">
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
        <FontRow
          title="Interface font"
          desc="Menus, lists, buttons and headings."
          sample="New thread, Inbox, Settings, 12 files changed"
          list={FONT_IDS}
          value={ap.uiFont}
          stack="var(--font-ui)"
          onChange={(uiFont) => setAppearance({ uiFont })}
        />
        <FontRow
          title="Chat font"
          desc="What you and the agents write in a thread. Code in it keeps the code font."
          sample="The queue now survives a restart. Shall I add a test?"
          list={CHAT_FONTS}
          value={ap.chatFont}
          stack="var(--font-chat)"
          onChange={(chatFont) => setAppearance({ chatFont })}
        />
        <FontRow
          title="Code font"
          desc="Code, commands, diffs and the terminal."
          sample="if (held.length !== 0) return replay(held);"
          list={FONT_IDS}
          value={ap.codeFont}
          stack="var(--font-mono)"
          onChange={(codeFont) => setAppearance({ codeFont })}
        />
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

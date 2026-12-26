// The Settings sections (screens.md › Settings; round 3.2). The frame's layer (routes/SettingsLayer)
// owns the navigation and the motion; each section here owns its content.
import type { SettingsSection } from "../routes/settings-sections.ts";
import { Appearance } from "./Appearance.tsx";
import { General } from "./General.tsx";
import { GitHub } from "./GitHub.tsx";
import { Keyboard } from "./Keyboard.tsx";
import { Privacy } from "./Privacy.tsx";
import { Providers } from "./Providers.tsx";
import { Relay } from "./Relay.tsx";
import { Subagents } from "./Subagents.tsx";
import { Updates } from "./Updates.tsx";

const SECTIONS: Record<SettingsSection, () => React.JSX.Element> = {
  general: General,
  appearance: Appearance,
  providers: Providers,
  github: GitHub,
  subagents: Subagents,
  relay: Relay,
  keyboard: Keyboard,
  privacy: Privacy,
  updates: Updates,
};

export function SettingsBody({ section }: { section: SettingsSection }) {
  const Section = SECTIONS[section];
  return <Section />;
}

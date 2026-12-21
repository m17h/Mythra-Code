// The Settings sections (screens.md › Settings; round 3.2). The frame's layer (routes/SettingsLayer)
// owns the navigation and the motion; each section here owns its content.
import type { SettingsSection } from "../routes/settings-sections.ts";
import { Appearance } from "./Appearance.tsx";
import { General } from "./General.tsx";
import { Keyboard } from "./Keyboard.tsx";
import { OldData } from "./OldData.tsx";
import { Providers } from "./Providers.tsx";
import { Relay } from "./Relay.tsx";
import { Subagents } from "./Subagents.tsx";

const SECTIONS: Record<SettingsSection, () => React.JSX.Element> = {
  general: General,
  appearance: Appearance,
  providers: Providers,
  subagents: Subagents,
  relay: Relay,
  oldData: OldData,
  keyboard: Keyboard,
};

export function SettingsBody({ section }: { section: SettingsSection }) {
  const Section = SECTIONS[section];
  return <Section />;
}

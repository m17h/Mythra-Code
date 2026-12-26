import type { IconName } from "../ui/Icon.tsx";

/** Settings' sections, in order (screens.md › Settings; round 3.2 fills most of them in). */
export const SETTINGS_SECTIONS = [
  "general",
  "appearance",
  "providers",
  "github",
  "subagents",
  "relay",
  "keyboard",
  "privacy",
  "updates",
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const SECTION_META: Record<SettingsSection, { label: string; icon: IconName }> = {
  general: { label: "General", icon: "sliders" },
  appearance: { label: "Appearance", icon: "palette" },
  providers: { label: "Providers", icon: "plug" },
  github: { label: "GitHub", icon: "fork" },
  subagents: { label: "Sub-agents", icon: "agents" },
  relay: { label: "Agent Relay", icon: "relay" },
  keyboard: { label: "Keyboard", icon: "keyboard" },
  privacy: { label: "Privacy", icon: "shield" },
  updates: { label: "Updates", icon: "arrow-down" },
};

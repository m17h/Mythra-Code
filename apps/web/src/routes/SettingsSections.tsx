import { SettingsBody } from "../settings/index.tsx";
import type { SettingsSection } from "./settings-sections.ts";

/** Mounts a Settings section; the sections themselves live in src/settings/. */
export function SectionBody({ section }: { section: SettingsSection }) {
  return <SettingsBody section={section} />;
}

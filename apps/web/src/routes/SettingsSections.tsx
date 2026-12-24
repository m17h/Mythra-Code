import { later } from "../ui/later.ts";

/** A Settings section, from src/settings/. Its code isn't needed to open the app, so it loads after. */
export const SectionBody = later(() => import("../settings/index.tsx").then((m) => m.SettingsBody));

import { lazyRouteComponent } from "@tanstack/react-router";

/** A Settings section, from src/settings/. Its code isn't needed to open the app, so it loads after. */
export const SectionBody = lazyRouteComponent(
  () => import("../settings/index.tsx"),
  "SettingsBody",
);

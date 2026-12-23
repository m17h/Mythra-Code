import { useSearch } from "@tanstack/react-router";
import type { ProjectSearch } from "../project/nav.ts";

/**
 * The layer over the main area, by the sidebar row it belongs to: "settings", "add" (Add project), or
 * the project's id. Exactly one row is current, and while a layer covers the page it's the layer's.
 */
export function useCover(): string | undefined {
  const s = useSearch({ strict: false }) as ProjectSearch & { settings?: string };
  // Settings opens over a project's layer, so it goes first.
  if (s.settings) return "settings";
  return s.projectSettings ?? (s.setup === "new" ? "add" : s.setup);
}

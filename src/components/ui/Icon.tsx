import type { ComponentType } from "react";

export type IconSize = "xs" | "sm" | "md" | "lg" | "xl";
export const ICON_PX: Record<IconSize, number> = { xs: 12, sm: 14, md: 16, lg: 20, xl: 24 };

/** Any lucide icon (or a component with the same props). */
export type IconComponent = ComponentType<{ size?: number | string; strokeWidth?: number | string; className?: string; "aria-hidden"?: boolean | "true" | "false"; "aria-label"?: string; role?: string }>;

/**
 * The one icon wrapper (02 P7). Sizes are 12 / 14 / 16 / 20 (24 only for
 * illustrations); stroke is 1.75 for every lucide icon (set globally in
 * styles/ui/base.css, so a bare `<GitBranch size={14} />` matches too).
 * Decorative unless `label` is given.
 */
export function Icon({ icon: Glyph, size = "md", label, className }: { icon: IconComponent; size?: IconSize; label?: string; className?: string }) {
  return <Glyph size={ICON_PX[size]} strokeWidth={1.75} className={className} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })} />;
}

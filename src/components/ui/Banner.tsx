import type { ReactNode } from "react";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { cx } from "./cx";
import type { IconComponent } from "./Icon";

export type BannerTone = "info" | "success" | "warning" | "danger" | "neutral";
const ICONS: Record<BannerTone, IconComponent> = { info: Info, success: CircleCheck, warning: TriangleAlert, danger: CircleAlert, neutral: Info };

/**
 * Inline notice inside a container (02 P9.14): full width, 8px radius, tone
 * tint with a tone hairline, a 16px icon, small text, at most one action and
 * an optional close. Errors say what happened and what to do. Use a Toast for
 * things that happened elsewhere; a Banner is about the place it sits in.
 */
export function Banner({ tone = "info", title, children, action, onDismiss, icon, className, role }: {
  tone?: BannerTone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  icon?: IconComponent | null;
  className?: string;
  role?: "status" | "alert";
}) {
  const Glyph = icon === null ? null : icon ?? ICONS[tone];
  return (
    <div className={cx("ui-banner", `tone-${tone}`, className)} role={role ?? (tone === "danger" ? "alert" : "status")}>
      {Glyph && <Glyph size={16} aria-hidden="true" className="ui-banner-icon" />}
      <div className="ui-banner-copy">
        {title && <strong className="ui-banner-title">{title}</strong>}
        {children && <div className="ui-banner-text">{children}</div>}
      </div>
      {action && <div className="ui-banner-action">{action}</div>}
      {onDismiss && <button type="button" className="ui-banner-close" aria-label="Dismiss" onClick={onDismiss}><X size={14} aria-hidden="true" /></button>}
    </div>
  );
}

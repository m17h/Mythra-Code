import type { CSSProperties } from "react";
import type { Provider } from "../../types";
import { ProviderLogo } from "../BrandLogos";
import { cx } from "./cx";

const NAMES: Record<Provider, string> = {
  openai: "OpenAI",
  openai_custom: "Experiential Labs",
  claude: "Claude",
  cursor: "Cursor",
  openrouter: "OpenRouter",
  lmstudio: "LM Studio",
};

export function providerName(provider: Provider): string {
  return NAMES[provider] ?? provider;
}

/**
 * A provider's mark on its brand plate (06 A.8): a rounded square in the
 * provider's plate colour (--brand-* tokens, the same in every theme), the
 * glyph at 62% of the plate, radius = size × 0.25. Sizes 14 (sidebar, menus,
 * chips), 20 (transcript, roster), 28 (settings accounts, onboarding). App
 * icons (Codex, Cursor's dark icon, LM Studio) fill the plate. The user's
 * logo choices (Settings › Appearance) still apply.
 *
 * Decorative unless `label` is true (then it is an image named after the
 * provider); in rows the provider's name is usually already in the text.
 */
export function ProviderMark({ provider, size = 14, label = false, className, style }: {
  provider: Provider;
  size?: 14 | 20 | 28;
  label?: boolean | string;
  className?: string;
  style?: CSSProperties;
}) {
  const glyph = Math.round(size * 0.62);
  const a11y = label ? { role: "img" as const, "aria-label": typeof label === "string" ? label : providerName(provider) } : { "aria-hidden": true as const };
  return (
    <span className={cx("ui-provider-mark", className)} data-provider={provider} data-size={size} style={{ "--mark-size": `${size}px`, "--mark-glyph": `${glyph}px`, ...style } as CSSProperties} {...a11y}>
      <ProviderLogo provider={provider} size={glyph} />
    </span>
  );
}

/**
 * The typed side of the design tokens. styles/tokens.css is the single source of every value; this
 * module gives code that can't use CSS (Web Animations, canvas charts, the virtualizer's row sizes)
 * typed names and readers, so nothing restates a value and drifts.
 *
 * In CSS and inline styles, write `var(--token)`, or `tokenVar("dur-4")` from TypeScript.
 */

/** Every token in styles/tokens.css that code reads, without the leading `--`. Add a token to both. */
export const TOKENS = [
  // Surfaces and text
  "bg-app",
  "bg-panel",
  "bg-content",
  "bg-raised",
  "bg-sunken",
  "bg-bubble",
  "bg-overlay",
  "scrim",
  "text-1",
  "text-prose",
  "text-2",
  "text-3",
  "text-4",
  // Lines, fills, the primary button
  "line-1",
  "line-2",
  "line-3",
  "fill-hover",
  "fill-press",
  "fill-selected",
  "fill-quiet",
  "key",
  "key-hover",
  "on-key",
  // Accent, status, focus
  "accent",
  "accent-text",
  "accent-soft",
  "accent-line",
  "on-accent",
  "positive",
  "positive-soft",
  "negative",
  "negative-soft",
  "live",
  "focus",
  "link",
  "selection",
  "tip-bg",
  "tip-fg",
  "tip-line",
  // Code, diff, terminal, charts
  "diff-add",
  "diff-del",
  "ansi-green",
  "ansi-red",
  "ansi-yellow",
  "ansi-blue",
  "ansi-magenta",
  "ansi-cyan",
  "chart-bar",
  "chart-grid",
  // Elevation
  "shadow-1",
  "shadow-2",
  "shadow-3",
  "shadow-composer",
  // Type
  "font-ui",
  "font-display",
  "font-chat",
  "font-mono",
  "fs-caption",
  "fs-meta",
  "fs-ui",
  "fs-row",
  "fs-body",
  "fs-code",
  "fs-title",
  "fs-heading",
  "fs-display",
  "fs-hero",
  "lh-caption",
  "lh-meta",
  "lh-ui",
  "lh-row",
  "lh-body",
  "lh-code",
  "lh-title",
  "lh-heading",
  "lh-display",
  "lh-hero",
  // Sizes the layout code reads
  "row-h",
  "control-h",
  "control-h-sm",
  "control-h-lg",
  "toolbar-h",
  "pane-head-h",
  "caption-zone",
  "sidebar-w",
  "sidebar-min",
  "sidebar-max",
  "agents-w",
  "agents-min",
  "agents-max",
  "drawer-h",
  "drawer-min",
  "conv-min",
  "measure",
  // Motion
  "dur-1",
  "dur-2",
  "dur-3",
  "dur-4",
  "dur-5",
  "dur-exit",
  "dur-layer-exit",
  "dur-sheen",
  "stagger",
  "stagger-line",
  "delay-room",
  "delay-push",
  "tip-delay",
  "tip-warm",
  "ease-glide",
  "ease-out",
  "ease-in",
  "ease-in-out",
  "spring-snap",
  "spring-pop",
  "rise",
  "nudge",
  "push",
  "pop-from",
] as const;
export type Token = (typeof TOKENS)[number];

/** `var(--token)`, for inline styles and Web Animations keyframes. */
export function tokenVar(name: Token): string {
  return `var(--${name})`;
}

function rootStyle(el?: Element): CSSStyleDeclaration {
  return getComputedStyle(el ?? document.documentElement);
}

/** The token's current value as the browser resolves it (after theme, mode and motion settings). */
export function readToken(name: Token, el?: Element): string {
  return rootStyle(el).getPropertyValue(`--${name}`).trim();
}

/** A length or duration token as a number (px or ms). Reduced motion is already applied. */
export function readNumber(name: Token, el?: Element): number {
  return toNumber(readToken(name, el));
}

/** px or ms. The production build shortens `170ms` to `.17s`, so seconds are read too. */
export function toNumber(token: string): number {
  const value = Number.parseFloat(token);
  if (!Number.isFinite(value)) return 0;
  return /[\d.]s$/.test(token) ? value * 1000 : value;
}

/** Durations in ms, from the tokens. A duration token under reduced motion reads 1 ms or a short fade. */
export type DurationToken = Extract<
  Token,
  `dur-${string}` | `stagger${string}` | `delay-${string}`
>;
export type EasingToken = Extract<Token, `ease-${string}` | `spring-${string}`>;

/**
 * Options for `element.animate()`, read from the tokens so Web Animations and CSS transitions share
 * one clock and one reduced-motion switch. `linear()` springs work in WebView2 and WKWebView.
 */
export function timing(
  duration: DurationToken,
  easing: EasingToken,
  delay?: DurationToken,
): KeyframeAnimationOptions {
  return {
    duration: readNumber(duration),
    easing: readToken(easing) || "ease-out",
    delay: delay ? readNumber(delay) : 0,
    fill: "both",
  };
}

/** True while the app runs with reduced motion (Settings › Appearance). */
export function motionReduced(): boolean {
  return document.documentElement.getAttribute("data-motion") === "reduced";
}

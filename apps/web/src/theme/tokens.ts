/**
 * The typed side of the design tokens. styles/tokens.css is the single source of every value; this
 * module gives code that can't use CSS (Web Animations, canvas charts, the virtualizer's row sizes)
 * typed names and readers, so nothing restates a value and drifts.
 *
 * In CSS and inline styles, write `var(--token)`.
 */

/** The tokens in styles/tokens.css that code reads, without the leading `--`. Add one here to read it. */
export type Token =
  | "sidebar-min"
  | "sidebar-max"
  | "agents-min"
  | "agents-max"
  | "drawer-min"
  | "conv-min"
  | "layer-min"
  | "dur-3"
  | "dur-4"
  | "dur-5"
  | "dur-exit"
  | "dur-layer-exit"
  | "delay-room"
  | "tip-delay"
  | "tip-warm"
  | "ease-glide"
  | "ease-in"
  | "ease-out"
  | "ease-in-out"
  | "spring-snap";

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

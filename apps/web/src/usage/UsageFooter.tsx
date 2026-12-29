// The sidebar's Usage row (decisions/0025): the figure at its end, and the card that opens over it on
// hover or keyboard focus. The row follows the model the user is working with (followed.ts), or stays on
// the line they pinned: the pin is the one stored value, and none means automatic. The card has the
// switch between the two, then a line per limit, credit and spend to pin. Tab goes from the row into the
// card and on to the next row; Esc closes it. A press on the row opens the Usage page.
import {
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { useProviders } from "../data/hooks.ts";
import { useMinute } from "../frame/clock.ts";
import { readNumber } from "../theme/tokens.ts";
import { useRefreshLimits, useUsage, useUsagePin, useUsageShow } from "./data.ts";
import { useFollowed } from "./followed.ts";
import {
  apiSpend,
  automaticFigure,
  creditsGroups,
  type Figure,
  pinnedFigure,
  pinOf,
  planGroups,
  type Reported,
} from "./footer.ts";
import { formatUsd } from "./math.ts";
import { type CardPin, UsageCard } from "./UsageCard.tsx";
import s from "./UsageFooter.module.css";

/** Time to cross the gap between the row and the card. */
const LEAVE_MS = 160;

export function UsageFooter({ children }: { children: (figure: ReactNode) => ReactNode }) {
  const { summary, limits, credits } = useUsage();
  const { providers } = useProviders();
  const { show } = useUsageShow();
  const saved = useUsagePin();
  const { followed, loading } = useFollowed();
  const now = useMinute();
  const usd = apiSpend(summary?.today);
  const reported = useMemo((): Reported => {
    const list = [...providers.values()].map((p) => ({ ...p, id: String(p.id) }));
    const plans = planGroups(limits, list, show, now);
    return { plans, credits: creditsGroups(credits, list, show), usd };
  }, [limits, credits, providers, show, now, usd]);
  const last = useRef<Figure | null>(null);
  const pinned = pinnedFigure(reported, saved.pinned);
  // Before the first figures arrive, a provider without any isn't known to have none.
  const automatic = loading || !summary ? undefined : automaticFigure(reported, followed);
  // Not known yet: the row keeps what it shows.
  const figure = pinned ?? (automatic === undefined ? last.current : automatic);
  useEffect(() => {
    last.current = figure;
  }, [figure]);
  const pin: CardPin = {
    ...saved,
    reported: pinned !== null,
    // What the row shows; when that's "No plan usage", what it would with nothing to follow.
    stay: () => saved.pin(pinOf(figure) ?? pinOf(automaticFigure(reported, null))),
  };

  const row = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const [wanted, setWanted] = useState(false);
  const open = wanted && pinOf(automaticFigure(reported, null)) !== null;
  useRefreshLimits(open);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const set = (next: boolean, after = 0) => {
    window.clearTimeout(timer.current);
    if (after === 0) setWanted(next);
    else timer.current = window.setTimeout(() => setWanted(next), after);
  };
  const opener = () => row.current?.querySelector("button") ?? null;
  const inside = (t: EventTarget | null) =>
    t instanceof Node && (row.current?.contains(t) || card.current?.contains(t));

  // Portal events reach the row through React's tree, so these cover the card as well.
  const onFocus = (e: FocusEvent) => {
    if (e.target === opener() && e.target.matches(":focus-visible")) set(true);
  };
  const onBlur = (e: FocusEvent) => {
    if (!inside(e.relatedTarget)) set(false);
  };
  const onClick = (e: MouseEvent) => {
    if (e.target instanceof Node && row.current?.contains(e.target)) set(false);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (card.current?.contains(document.activeElement)) opener()?.focus();
      set(false);
      return;
    }
    if (e.key !== "Tab") return;
    const items = [...(card.current?.querySelectorAll<HTMLElement>("button:enabled") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) {
      if (e.shiftKey || !items[0]) return;
      e.preventDefault();
      items[0].focus();
    } else if (e.shiftKey && at === 0) {
      e.preventDefault();
      opener()?.focus();
    } else if (!e.shiftKey && at === items.length - 1) {
      // From the row, the browser's own Tab goes on to what follows it.
      opener()?.focus();
      set(false);
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only watches its button and the card
    <div
      ref={row}
      onPointerEnter={(e) => e.pointerType === "mouse" && set(true, readNumber("tip-delay"))}
      onPointerLeave={(e) => e.pointerType === "mouse" && set(false, LEAVE_MS)}
      onFocus={onFocus}
      onBlur={onBlur}
      onClickCapture={onClick}
      onKeyDown={onKeyDown}
    >
      {children(
        figure && <FigureText key={figureKey(figure)} figure={figure} providers={providers} />,
      )}
      <UsageCard
        open={open}
        box={card}
        opener={row}
        reported={reported}
        providers={providers}
        now={now}
        pin={pin}
        onClose={() => set(false)}
      />
    </div>
  );
}

/** Another figure fades in; the same one with a new number doesn't. */
const figureKey = (f: Figure) => (f.kind === "none" ? `none:${f.provider}` : (pinOf(f) ?? ""));

/** "[logo] 5-hour · 62% left", "[logo] $4.20 left". With several accounts, the account's name, which is cut before the figure. */
function FigureText({
  figure,
  providers,
}: {
  figure: Figure;
  providers: ReturnType<typeof useProviders>["providers"];
}) {
  if (figure.kind === "api") {
    return <span className={s.figure}>API · {formatUsd(figure.usd)} today</span>;
  }
  const id = figure.kind === "plan" ? figure.group.provider : figure.provider;
  const provider = [...providers.values()].find((p) => p.id === id);
  if (figure.kind === "none") {
    return (
      <span className={s.figure}>
        <ProviderLogo provider={provider} size={12} />
        <span className={s.account}>
          No plan usage<span className={s.hidden}> for {providerName(provider)}</span>
        </span>
      </span>
    );
  }
  if (figure.kind === "credits") {
    const { line, known } = figure;
    return (
      <span className={s.figure}>
        <ProviderLogo provider={provider} size={12} />
        <span className={s.hidden}>{providerName(provider)} </span>
        <span className={s.value}>
          {/* Dollars say what they are; a word on its own doesn't. */}
          <span className={known ? s.hidden : undefined}>{line.label} </span>
          {line.share.text}
        </span>
      </span>
    );
  }
  const { group, line } = figure;
  return (
    <span className={s.figure}>
      <ProviderLogo provider={provider} size={12} />
      <span className={s.hidden}>{providerName(provider)} </span>
      {group.account && <span className={s.account}>{group.account}</span>}
      <span className={s.value}>
        {group.account && "· "}
        {line.label} · {line.share.text}
      </span>
    </span>
  );
}

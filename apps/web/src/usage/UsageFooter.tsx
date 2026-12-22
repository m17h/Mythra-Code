// The sidebar's Usage row (decisions/0017, F2): the figure at its end, and the card that opens over it
// on hover or keyboard focus. The card lists each signed-in plan's 5-hour and weekly limits and
// today's API spend; pressing one pins it to the row, pressing it again unpins it. Tab goes from the
// row into the card and on to the next row; Esc closes it. A press on the row opens the Usage page.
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
import { apiSpend, type Figure, footerFigure, planGroups } from "./footer.ts";
import { formatUsd } from "./math.ts";
import { UsageCard } from "./UsageCard.tsx";
import s from "./UsageFooter.module.css";

/** Time to cross the gap between the row and the card. */
const LEAVE_MS = 160;

export function UsageFooter({ children }: { children: (figure: ReactNode) => ReactNode }) {
  const { summary, limits } = useUsage();
  const { providers } = useProviders();
  const { show } = useUsageShow();
  const pin = useUsagePin();
  const now = useMinute();
  const groups = useMemo(() => {
    const list = [...providers.values()].map((p) => ({ id: String(p.id), accounts: p.accounts }));
    return planGroups(limits, list, show, now);
  }, [limits, providers, show, now]);
  const usd = apiSpend(summary?.today);
  const figure = footerFigure(groups, usd, pin.pinned);

  const row = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const [wanted, setWanted] = useState(false);
  const open = wanted && figure !== null;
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
      {children(figure && <FigureText figure={figure} providers={providers} />)}
      <UsageCard
        open={open}
        box={card}
        opener={row}
        groups={groups}
        usd={usd}
        providers={providers}
        now={now}
        pin={pin}
        onClose={() => set(false)}
      />
    </div>
  );
}

/** "[logo] 5-hour · 62% left". With several accounts, the account's name, which is cut before the figure. */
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
  const { group, line } = figure;
  const provider = [...providers.values()].find((p) => p.id === group.provider);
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

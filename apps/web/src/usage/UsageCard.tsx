// The card over the sidebar's Usage row (UsageFooter.tsx): one group per signed-in plan, a line per
// limit it reports (5-hour, Weekly) with what's left and when it resets, then today's API spend. Each
// line is a button that pins it to the row, or in a thread shows it there while the user stays.
import type { EntityOf } from "@mythra/client";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { Icon } from "../ui/Icon.tsx";
import { usePresence } from "../ui/presence.ts";
import { API_SPEND_PIN, type PlanGroup } from "./footer.ts";
import { Meter } from "./Meter.tsx";
import { formatUsd } from "./math.ts";
import { ageText } from "./shown.ts";
import s from "./UsageFooter.module.css";

const GAP = 4;
const EDGE = 8;

export interface CardPin {
  pinned: string | null;
  pin: (id: string | null) => void;
  disabled: boolean;
  error: string | undefined;
  /** In a thread: a press picks for it, and the saved pin stays. */
  here: boolean;
}

export function UsageCard({
  open,
  box,
  opener,
  groups,
  usd,
  providers,
  now,
  pin,
  onClose,
}: {
  open: boolean;
  box: RefObject<HTMLDivElement | null>;
  opener: RefObject<HTMLElement | null>;
  groups: readonly PlanGroup[];
  usd: number | null;
  providers: ReadonlyMap<string, EntityOf<"provider">>;
  now: number;
  pin: CardPin;
  onClose: () => void;
}) {
  const { mounted, state } = usePresence(open);
  const close = useRef(onClose);
  close.current = onClose;

  // Above the row, growing up from it as lines arrive.
  useLayoutEffect(() => {
    const el = box.current;
    if (!open || !el) return;
    const a = opener.current?.getBoundingClientRect();
    if (!a) return;
    el.style.left = `${Math.round(Math.max(EDGE, a.left))}px`;
    el.style.bottom = `${Math.round(window.innerHeight - a.top + GAP)}px`;
    el.style.maxHeight = `${Math.round(a.top - GAP - EDGE)}px`;
  }, [open, box, opener]);

  useEffect(() => {
    if (!open) return;
    const away = () => close.current();
    window.addEventListener("resize", away);
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("resize", away);
      window.removeEventListener("blur", away);
    };
  }, [open]);

  if (!mounted) return null;
  const line = (id: string, label: string, body: ReactNode) => {
    const on = pin.pinned === id;
    return (
      <button
        key={id}
        type="button"
        className={s.line}
        aria-pressed={on}
        disabled={pin.disabled}
        onClick={() => pin.pin(on ? null : id)}
      >
        <span>{label}</span>
        {body}
        <span className={s.pin}>
          <Icon name="pin" size={12} />
        </span>
      </button>
    );
  };
  return createPortal(
    // biome-ignore lint/a11y/useSemanticElements: a fieldset can't be this grid
    <div ref={box} role="group" aria-label="Limits" data-state={state} className={s.card}>
      {groups.map((g) => {
        const provider = [...providers.values()].find((p) => p.id === g.provider);
        const age = ageText(g.asOf, now);
        return (
          <div key={g.lines[0]?.id} className={s.group}>
            <div className={s.head}>
              <ProviderLogo provider={provider} />
              <span className={s.name}>
                {[providerName(provider), g.account].filter(Boolean).join(" · ")}
              </span>
              {age && <span className={s.age}>{age}</span>}
            </div>
            {g.lines.map((l) =>
              line(
                l.id,
                l.label,
                <>
                  <Meter percent={l.share.fill} near={l.share.near} width={56} />
                  <span className={l.share.near ? s.near : s.amount}>{l.share.text}</span>
                  <span className={s.reset}>{l.reset}</span>
                </>,
              ),
            )}
          </div>
        );
      })}
      {usd !== null && (
        <div className={s.group}>
          {line(
            API_SPEND_PIN,
            "API keys",
            <span className={s.spend}>{formatUsd(usd)} billed today</span>,
          )}
        </div>
      )}
      <p className={s.note} role={pin.error ? "alert" : undefined}>
        {pin.error ??
          (pin.here
            ? "Pick one to show it while you're in this thread."
            : "Pick one to keep it in the sidebar.")}
      </p>
    </div>,
    document.body,
  );
}

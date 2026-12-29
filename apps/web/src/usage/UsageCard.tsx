// The card over the sidebar's Usage row (UsageFooter.tsx): the switch that has the row follow the model
// the user works with, then one group per signed-in plan, a line per limit it reports (5-hour, Weekly,
// Monthly) with what's left and when it resets, the credits left on a key, and today's API spend. Each
// line is a button that pins it to the row, which turns the switch off; the pinned one's unpins it.
import type { EntityOf } from "@mythra/client";
import {
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { ProviderLogo, providerName } from "../composer/ProviderLogo.tsx";
import { Icon } from "../ui/Icon.tsx";
import { usePresence } from "../ui/presence.ts";
import { Switch } from "../ui/Switch.tsx";
import { API_SPEND_PIN, type Reported } from "./footer.ts";
import { Meter } from "./Meter.tsx";
import { formatUsd } from "./math.ts";
import { ageText } from "./shown.ts";
import s from "./UsageFooter.module.css";

const GAP = 4;
const EDGE = 8;
const SWITCH = "Switch automatically";

/** A press beside the buttons (the switch's words, a name) takes no focus from them: that closes the card. */
const keepFocus = (e: MouseEvent) => {
  if (e.target instanceof Element && !e.target.closest("button")) e.preventDefault();
};

export interface CardPin {
  pinned: string | null;
  pin: (id: string | null) => void;
  disabled: boolean;
  error: string | undefined;
  /** The pinned line is there to show. */
  reported: boolean;
  /** Pins what the row shows now. */
  stay: () => void;
}

export function UsageCard({
  open,
  box,
  opener,
  reported,
  providers,
  now,
  pin,
  onClose,
}: {
  open: boolean;
  box: RefObject<HTMLDivElement | null>;
  opener: RefObject<HTMLElement | null>;
  reported: Reported;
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
  const { usd } = reported;
  const automatic = pin.pinned === null;
  // Credits still being read the first time have no line yet.
  const groups = [
    ...reported.plans,
    ...reported.credits.flatMap((c) =>
      c.line ? [{ ...c, account: undefined, lines: [c.line] }] : [],
    ),
  ];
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
    <div
      ref={box}
      role="group"
      aria-label="Limits"
      data-state={state}
      className={s.card}
      onMouseDown={keepFocus}
    >
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the switch in it is a button, which a label can name */}
      <label className={s.auto}>
        {SWITCH}
        <Switch
          checked={automatic}
          label={SWITCH}
          disabled={pin.disabled}
          onChange={(on) => (on ? pin.pin(null) : pin.stay())}
        />
      </label>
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
                  {/* An empty bar would read as nothing left where the share isn't known. */}
                  {l.share.fill === null ? (
                    <span />
                  ) : (
                    <Meter percent={l.share.fill} near={l.share.near} width={56} />
                  )}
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
          (automatic
            ? "Follows the model you're using. Pick one to keep it."
            : pin.reported
              ? "Stays in the sidebar wherever you are."
              : "What you picked isn't reported now, so this follows your model.")}
      </p>
    </div>,
    document.body,
  );
}

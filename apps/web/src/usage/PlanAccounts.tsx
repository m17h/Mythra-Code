// The "2 accounts" button beside a pooled plan (M3.38) and its popover: each account's name, the
// email it's signed in with (shown to the user here, never logged), and its own windows with what's
// left or used and when each resets. A window the pool counts for only some accounts is named
// here. Shown together only: each thread runs on its own account until the user moves it.
import type { EntityOf } from "@mythra/client";
import { useRef, useState } from "react";
import { Sheet } from "../thread-about/Sheet.tsx";
import { Meter } from "./Meter.tsx";
import s from "./PlanAccounts.module.css";
import type { Pooled, PoolLimit } from "./pooled.ts";
import { byWindow, resetText, type UsageShow, windowLabel, windowShare } from "./shown.ts";

type Account = NonNullable<EntityOf<"provider">["accounts"]>[number];

const names = (list: readonly string[]) =>
  list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;

export function PlanAccounts({
  providerName,
  accounts,
  limits,
  pooled,
  show,
  now,
}: {
  providerName: string;
  /** The signed-in plan accounts the row pools, in order. */
  accounts: readonly Account[];
  /** The provider's windows, every account's. */
  limits: readonly (PoolLimit & { reset?: boolean | undefined })[];
  pooled: readonly Pooled[];
  show: UsageShow;
  now: number;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const nameOf = (id: string) => accounts.find((a) => a.id === id)?.name ?? id;
  const partial = pooled.filter((p) => p.partial);
  return (
    <>
      <button
        ref={opener}
        type="button"
        className={s.opener}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {accounts.length} accounts
      </button>
      <Sheet
        open={open}
        onClose={(refocus) => {
          setOpen(false);
          if (refocus) opener.current?.focus();
        }}
        opener={opener}
        label={`${providerName} accounts`}
      >
        <div className={s.body}>
          {accounts.map((a) => {
            const own = byWindow(limits.filter((l) => (l.account ?? "main") === a.id));
            return (
              <section key={a.id} className={s.account} aria-label={a.name}>
                <div className={s.head}>
                  <span className={s.name}>{a.name}</span>
                  {a.email && <span className={s.email}>{a.email}</span>}
                </div>
                {own.length === 0 && <p className={s.none}>No limits reported yet.</p>}
                {own.map((l) => {
                  const share = windowShare(l, show);
                  return (
                    <div key={l.window} className={s.line}>
                      <span className={s.label}>{windowLabel(l.window)}</span>
                      <Meter percent={share.fill} near={share.near} width={72} />
                      <span className={share.near ? `${s.figure} ${s.near}` : s.figure}>
                        {share.text}
                      </span>
                      <span className={s.reset}>{resetText(l, now)}</span>
                    </div>
                  );
                })}
              </section>
            );
          })}
          {partial.map((p) => (
            <p key={p.window} className={s.note}>
              {windowLabel(p.window)} counts {names(p.accounts.map(nameOf))} only:{" "}
              {names(accounts.filter((a) => !p.accounts.includes(a.id)).map((a) => a.name))}{" "}
              {accounts.length - p.accounts.length === 1 ? "doesn't" : "don't"} report it.
            </p>
          ))}
          <p className={s.note}>
            Added together for this view only. A thread stays on its own account until you move it.
          </p>
        </div>
      </Sheet>
    </>
  );
}

// Before an extra run starts (M4.6, product.md §2.11): the reasons to think twice, and one checkbox
// that has to be ticked first. Try another approach, sending plan items and a second opinion share
// it, so all ask the same way: a run billed to a key, a plan that may not have the room, and a disk
// budget it would go over. The user can pick another model or account beside it; nothing here does.
import type { EntityOf } from "@mythra/client";
import { useId, useRef, useState } from "react";
import { accountOf, MAIN } from "../composer/accounts.ts";
import { useDiskWarning } from "../disk/data.ts";
import { openDiskSpace } from "../disk/open.ts";
import { useMinute } from "../frame/clock.ts";
import { Checkbox } from "../ui/Checkbox.tsx";
import { useUsage } from "./data.ts";
import s from "./Headroom.module.css";
import { checkStart, type StartCheck } from "./start-check.ts";

export type StartGate = ReturnType<typeof useStartGate>;

const NOTHING: StartCheck = { reasons: [], note: null };

export function useStartGate({
  provider,
  account,
  model,
  models,
  projectId,
  runs,
}: {
  provider: EntityOf<"provider"> | undefined;
  /** The sign-in it would run on; absent: the provider's default. */
  account: string | undefined;
  model: string | undefined;
  /** Each provider's models: a window for one model is told by its name. */
  models: ReadonlyMap<string, readonly { id: string; label: string }[]>;
  projectId: string;
  /** How many runs would start, each in a worktree of its own. */
  runs: number;
}) {
  const { limits, budgets, credits } = useUsage();
  const now = useMinute();
  const disk = useDiskWarning(projectId, runs);
  const { id, account: signIn } = accountOf(provider, account);
  const label = models.get(String(provider?.id))?.find((m) => m.id === model)?.label;
  const box = useRef<HTMLInputElement>(null);
  const [agreed, setAgreed] = useState<string>();
  const check = provider
    ? checkStart({
        billing: (signIn ?? provider).auth.billing,
        windows: limits.filter((l) => l.provider === provider.id && (l.account ?? MAIN) === id),
        budgets,
        credits: credits.find((c) => c.provider === provider.id),
        model: `${model} ${label}`,
        runs,
        now,
      })
    : NOTHING;
  const reasons = disk ? [...check.reasons, { id: "disk", text: disk }] : check.reasons;
  // What was agreed to: these reasons, for this many runs of this model on this sign-in. Anything new
  // asks again; a figure that moved a little doesn't.
  const asked = [provider?.id, id, model, runs, ...reasons.map((r) => r.id)].join("\n");
  return {
    reasons,
    note: check.note,
    agreed: agreed === asked,
    agree: (on: boolean) => setAgreed(on ? asked : undefined),
    /** Something has to be agreed to first: nothing may start. */
    waits: reasons.length > 0 && agreed !== asked,
    /** For a key that starts it: the box to tick takes focus. */
    ask: () => box.current?.focus(),
    box,
  };
}

export function StartNotice({
  gate,
  yes,
  plain,
}: {
  gate: StartGate;
  /** What ticking says: "Start it anyway". */
  yes: string;
  /** Inside a box already: no border of its own. */
  plain?: boolean;
}) {
  const id = useId();
  if (gate.reasons.length === 0) return gate.note ? <p className={s.none}>{gate.note}</p> : null;
  return (
    <div className={plain ? s.reasons : `${s.reasons} ${s.notice}`}>
      <div id={id} className={s.why}>
        {gate.reasons.map((r) => (
          <p key={r.id}>
            {r.text}{" "}
            {r.id === "disk" && (
              <button type="button" className={s.link} onClick={openDiskSpace}>
                Free up space…
              </button>
            )}
          </p>
        ))}
      </div>
      <Checkbox
        ref={gate.box}
        checked={gate.agreed}
        aria-describedby={id}
        onChange={(e) => gate.agree(e.target.checked)}
        label={yes}
      />
    </div>
  );
}

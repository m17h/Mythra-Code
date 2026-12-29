// Under a turn a plan limit stopped (M3.38, decisions/0013): which account hit its limit, and, when
// another signed-in account of the same provider has room, "Continue on <account>". One click moves
// the thread there and asks the agent to pick up where it stopped. It is only ever the user's
// click: no setting does it, and an account at its own limit is never offered. The engine's notice
// after the move says how the conversation went along.
import { useState } from "react";
import { continueTargets, MAIN } from "../composer/accounts.ts";
import { useCanCall } from "../data/commands.ts";
import { useClient, useProviders, useSelector } from "../data/hooks.ts";
import { callFailure } from "../settings/data.ts";
import { Button } from "../ui/Button.tsx";
import { useRefreshLimits, useUsage } from "../usage/data.ts";
import type { Turn } from "./rows.ts";
import styles from "./timeline.module.css";

/** Whether `turn` is its thread's last: only the last one's stop is the thread's state now. */
export function useIsLatest(turn: Turn): boolean {
  return useSelector((s) => {
    for (const t of s.entities.turn.values()) {
      if (t.threadId === turn.threadId && t.seq > turn.seq) return false;
    }
    return true;
  });
}

export function LimitOffer({ turn }: { turn: Turn }) {
  const client = useClient();
  const { providers } = useProviders();
  const { limits } = useUsage();
  const thread = useSelector((s) => s.entities.thread.get(turn.threadId));
  const latest = useIsLatest(turn);
  const allowed = useCanCall("thread.continueOnAccount");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const provider = providers.get(turn.binding.provider);
  const from = turn.binding.account ?? MAIN;
  const open =
    !!thread &&
    thread.state === "open" &&
    thread.lineage.kind !== "child" &&
    !thread.activeTurnId &&
    latest &&
    (provider?.accounts?.length ?? 0) > 1;
  // What's left on each account is read again when the offer shows (at most once a minute).
  useRefreshLimits(open);
  if (!open || !provider) return null;
  const fromName = provider.accounts?.find((a) => a.id === from)?.name ?? "This account";
  const targets = continueTargets(provider, from, limits, Date.now());

  async function move(accountId: string) {
    if (busy) return;
    setBusy(accountId);
    setError(undefined);
    try {
      await client.call("thread.continueOnAccount", {
        threadId: turn.threadId,
        accountId,
        continue: true,
      });
    } catch (err) {
      setError(callFailure(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className={styles.offer} data-share="skip">
      <p className={styles.offerText}>
        {targets.length
          ? `${fromName} is at its plan limit. Continue on another account; the conversation goes along and the prompt cache starts over.`
          : `${fromName} is at its plan limit, and no other account has room right now.`}
      </p>
      {targets.length > 0 && (
        <div className={styles.offerActions}>
          {targets.map((a, i) => (
            <Button
              key={a.id}
              size="sm"
              variant={i === 0 ? "key" : "default"}
              busy={busy === a.id}
              disabled={!allowed || (busy !== null && busy !== a.id)}
              onClick={() => void move(a.id)}
            >
              Continue on {a.name}
            </Button>
          ))}
        </div>
      )}
      {error && (
        <p className={styles.offerError} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

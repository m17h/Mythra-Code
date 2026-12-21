// The account chip (M3.38, decisions/0013), shown when the thread's provider runs more than one
// sign-in. A new thread, or one whose agent hasn't run yet, just picks one. A thread whose
// conversation lives on one account moves only when the user confirms it here (or clicks the offer
// under a turn a plan limit stopped): the conversation goes along and the prompt cache starts over.
// Nothing moves a thread by itself.
import type { EntityOf } from "@mythra/client";
import { useState } from "react";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Picker, PickerFoot, PickerItem } from "../ui/Picker/index.ts";
import { useUsage } from "../usage/data.ts";
import { type Account, accountOf, accountsToShow, cannotTake } from "./accounts.ts";
import styles from "./Composer.module.css";
import { Icon } from "./icons.tsx";

type Provider = EntityOf<"provider">;

export function AccountPicker({
  provider,
  value,
  onPick,
  moves,
  disabled,
}: {
  provider: Provider | undefined;
  /** The binding's account; absent: a new thread, on the provider's default. */
  value: string | undefined;
  /** Picks or moves; a promise it returns is awaited before the confirm closes. */
  onPick: (accountId: string) => unknown;
  /** The thread's conversation is on its account: picking another moves it, after a confirm. */
  moves?: boolean | undefined;
  disabled?: string | undefined;
}) {
  const { limits } = useUsage();
  const [confirm, setConfirm] = useState<Account | null>(null);
  const [busy, setBusy] = useState(false);
  const list = accountsToShow(provider);
  if (!provider || list.length === 0) return null;
  const { id, account } = accountOf(provider, value);
  const name = account?.name ?? "Removed account";
  const now = Date.now();

  async function pick(a: Account) {
    setBusy(true);
    try {
      await onPick(a.id);
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Picker
        label="Account"
        disabled={!!disabled}
        opener={(props) => (
          <button
            {...props}
            className={styles.chip}
            aria-label={`Account: ${name}`}
            title={disabled}
          >
            <Icon name="person" size={14} />
            <span className={styles.chipText}>{name}</span>
            <span className={styles.chev}>
              <Icon name="chevron" size={12} />
            </span>
          </button>
        )}
      >
        {list.map((a) => {
          const why = a.id === id ? undefined : cannotTake(a, limits, String(provider.id), now);
          return (
            <PickerItem
              key={a.id}
              checked={a.id === id}
              disabled={!!why}
              reason={why}
              sub={a.status === "ready" ? (a.email ?? a.auth.label) : why}
              onSelect={() => {
                if (a.id === id) return;
                if (moves) setConfirm(a);
                else void pick(a);
              }}
            >
              {a.name}
            </PickerItem>
          );
        })}
        <PickerFoot>
          {moves
            ? "Moving the thread takes its conversation along. Its next turn runs on the account you pick."
            : "The agent runs on this sign-in and uses its plan."}
        </PickerFoot>
      </Picker>
      <Dialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm ? `Move this thread to ${confirm.name}?` : "Move this thread?"}
        description="Its conversation goes along, and its next turn runs on that account. The prompt cache starts over, so the first turn there reads the whole conversation again."
        actions={
          <>
            <Button data-autofocus="" onClick={() => setConfirm(null)}>
              Stay on {name}
            </Button>
            <Button variant="key" busy={busy} onClick={() => confirm && void pick(confirm)}>
              Move to {confirm?.name ?? "it"}
            </Button>
          </>
        }
      />
    </>
  );
}

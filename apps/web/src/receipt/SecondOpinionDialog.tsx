// Asking for a second opinion (product.md §2.6, M4.7): who reviews, who pays for it and what's left
// there, and what the reviewer gets, all before anything starts. One press sends one command with the
// billing shown here; the engine refuses it if that isn't so any more. A review is an extra paid
// run, so it asks the same way Try another approach does (usage/StartCheck.tsx): billed to a key, or a
// plan that may not have the room, needs a tick first.
import type { EntityOf } from "@mythra/client";
import type { Billing, BindingInput, ReceiptId, ThreadId } from "@mythra/protocol";
import { useState } from "react";
import { AccountPicker } from "../composer/AccountPicker.tsx";
import { accountOf, atLimit } from "../composer/accounts.ts";
import { accessChoices, unavailable } from "../composer/binding.ts";
import { ModelPicker } from "../composer/pickers.tsx";
import { useModels } from "../composer/useModels.ts";
import { useCommand } from "../data/commands.ts";
import { plainly } from "../done-when/model.ts";
import { useMinute } from "../frame/clock.ts";
import form from "../handoff/handoff.module.css";
import { type Target, targetOn } from "../handoff/target.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { useUsage } from "../usage/data.ts";
import { Headroom } from "../usage/Headroom.tsx";
import { pressingBudget } from "../usage/math.ts";
import { StartNotice, useStartGate } from "../usage/StartCheck.tsx";
import { isStale } from "./evidence.ts";
import styles from "./SecondOpinion.module.css";

type Provider = EntityOf<"provider">;

interface Props {
  thread: EntityOf<"thread">;
  receipt: EntityOf<"receipt">;
  /** Who can review it (`reviewersFor`). */
  reviewers: readonly Provider[];
  onClose: () => void;
  /** Instead of `onClose`, once the engine has started it. */
  onStarted: (reviewRunId: string) => void;
}

export function SecondOpinionDialog({ open, ...props }: Props & { open: boolean }) {
  return (
    <Dialog
      open={open}
      onClose={props.onClose}
      wide
      title="Get a second opinion"
      description={`Another agent reads attempt ${props.thread.label}'s changes and lists what it would fix. It can't change anything.`}
    >
      {open && <Body {...props} />}
    </Dialog>
  );
}

function Body({ thread, receipt, reviewers, onClose, onStarted }: Props) {
  const models = useModels(reviewers.map((p) => p.id));
  const { limits, credits, budgets } = useUsage();
  const now = useMinute();
  const [chosen, setChosen] = useState<Target>();
  const [account, setAccount] = useState<string>();
  const start = useCommand("review.start");

  const on = (p: Provider, prefer?: { model?: string | undefined; effort?: string | null }) =>
    targetOn(p, models.get(p.id) ?? [], "readOnly", prefer);
  /** Its plan has nothing left on the sign-in it would run on. */
  const full = (p: Provider, pick?: string) => {
    const { id, account: signIn } = accountOf(p, pick);
    return (signIn ?? p).auth.billing === "subscription" && atLimit(limits, p.id, id, now);
  };
  // Until you pick: the first that can run now, one with room on its plan before one without.
  const ready = reviewers.filter((p) => !unavailable(p));
  const first = ready.find((p) => !full(p)) ?? ready[0];
  const target = chosen ?? (first && on(first));
  const provider = reviewers.find((p) => p.id === target?.provider);
  const pick = (next: Partial<BindingInput>) => {
    const p = reviewers.find((x) => x.id === (next.provider ?? target?.provider));
    const other = p?.id !== target?.provider;
    if (other) setAccount(undefined);
    const effort = next.effort === undefined ? (target?.effort ?? null) : next.effort;
    setChosen(p && on(p, { model: next.model ?? (other ? undefined : target?.model), effort }));
  };

  const signIn = accountOf(provider, account);
  const auth = (signIn.account ?? provider)?.auth;
  const atItsLimit = provider !== undefined && full(provider, account);
  const gate = useStartGate({
    provider: target && !atItsLimit ? provider : undefined,
    account,
    model: target?.model,
    models,
    projectId: thread.projectId,
    runs: 1,
  });
  const blocked = target ? unavailable(provider) : undefined;
  // What pays is said here, so the meters show only where there's something to measure.
  const measured =
    auth?.billing === "subscription" ||
    (auth?.billing === "apiKey" &&
      (credits.some((c) => c.provider === provider?.id) || pressingBudget(budgets) !== null));

  const go = async () => {
    if (!target || !auth || gate.waits) return;
    const started = await start.run({
      threadId: thread.id as ThreadId,
      receiptId: receipt.id as ReceiptId,
      provider: target.provider as BindingInput["provider"],
      model: target.model,
      effort: target.effort,
      account: signIn.id,
      billing: auth.billing,
    });
    if (started) onStarted(started.result.reviewRunId);
  };

  return (
    <div className={form.body}>
      <div className={form.field}>
        <span className={form.label}>Reviewer</span>
        <div className={form.chips}>
          {target ? (
            <>
              <ModelPicker providers={reviewers} models={models} value={target} onChange={pick} />
              <AccountPicker provider={provider} value={account} onPick={setAccount} />
            </>
          ) : (
            <span className={form.quiet}>
              {ready.length > 0 ? "Loading models…" : "No other provider is ready to run."}
            </span>
          )}
        </div>
      </div>

      {provider && auth && (
        <div className={form.field}>
          <span className={form.label}>Who pays</span>
          <p className={styles.payer}>
            <Payer billing={auth.billing} label={auth.label} />
          </p>
          {measured && <Headroom provider={provider} account={account} />}
          {atItsLimit && (
            <p className={styles.refused}>
              This plan is at its limit. Pick another reviewer or account, or wait until it resets.
            </p>
          )}
          <StartNotice gate={gate} yes="Start the review anyway" plain />
        </div>
      )}

      <div className={form.field}>
        <span className={form.label}>What it gets</span>
        <p className={styles.payer}>
          Your first message, what counts as done, what the checks found and the changes, with its
          own copy of the files as this Receipt has them.
          {isStale(receipt) && " What changed after the Receipt isn't in it."}
        </p>
        {provider && <span className={form.quiet}>{held(provider)}</span>}
      </div>

      {start.error && (
        <p className={styles.refused} role="alert">
          Not started. {plainly(start.error)}
        </p>
      )}

      <div className={form.actions}>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="key"
          busy={start.pending}
          disabled={!target || !auth || !!blocked || atItsLimit || gate.waits || start.disabled}
          {...(blocked ? { tip: blocked } : {})}
          onClick={() => void go()}
        >
          Start review
        </Button>
      </div>
    </div>
  );
}

/** Who pays for the review, in one sentence. */
function Payer({ billing, label }: { billing: Billing; label: string }) {
  switch (billing) {
    case "subscription":
      return <>It counts against your plan, {label}.</>;
    case "apiKey":
      return (
        <>
          <strong>An API key pays for this review</strong>
          {label !== "API key" && ` (${label})`}: you're billed for what the reviewer reads and
          writes. No plan covers it.
        </>
      );
    case "cloud":
      return (
        <>
          <strong>Your cloud account pays for this review</strong> ({label}).
        </>
      );
    default:
      return <strong>Mythra can't tell what pays for this review.</strong>;
  }
}

/** What keeps it to reading, from what the provider says of its read-only mode. */
function held(provider: Provider): string {
  const { enforcement } =
    accessChoices(provider.capabilities.permissionModes).find((c) => c.level === "readOnly")
      ?.mode ?? {};
  return enforcement === "osSandbox"
    ? "A sandbox stops its commands from writing, and whatever else it asks for is refused."
    : "Whatever it asks to do beyond reading is refused. There's no sandbox under that, so if a file in its copy changes anyway, the review fails.";
}

// The Hand off dialog (product.md §2.12): pick who continues (the provider logo and model, as the
// composer shows them), where (this checkout, or a new worktree from the pinned snapshot), edit the
// briefing Mythra wrote from its records, and continue. A stale source is refused with its reason,
// and nothing goes out until Morgan rebuilds the briefing and chooses again.
import type { EntityOf } from "@mythra/client";
import type { AccessLevel, BindingInput, ModelInfo, ThreadId } from "@mythra/protocol";
import { useId, useState } from "react";
import { agentName } from "../composer/binding.ts";
import { AccessPicker, ModelPicker } from "../composer/pickers.tsx";
import { useModels } from "../composer/useModels.ts";
import { useProviders } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import styles from "./handoff.module.css";
import { suggestProvider, type Target, targetOn } from "./target.ts";
import { type Refusal, useHandoff } from "./useHandoff.ts";

type Thread = EntityOf<"thread">;
type Provider = EntityOf<"provider">;

export function HandoffDialog({
  thread,
  open,
  onClose,
  onStarted,
}: {
  thread: Thread;
  open: boolean;
  onClose: () => void;
  /** The new attempt's thread, once the engine created it. */
  onStarted: (threadId: string) => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title="Hand off"
      description="Continue this task on another model. Mythra writes the briefing from its own records, not a summary; edit it before you send."
    >
      {open && <Body thread={thread} onClose={onClose} onStarted={onStarted} />}
    </Dialog>
  );
}

function Body({
  thread,
  onClose,
  onStarted,
}: {
  thread: Thread;
  onClose: () => void;
  onStarted: (threadId: string) => void;
}) {
  const { providers: table } = useProviders();
  const providers = [...table.values()];
  const models = useModels(providers.map((p) => p.id));
  const [chosen, setChosen] = useState<Target | null>(null);
  const target = chosen ?? defaultTarget(providers, models, thread);
  const h = useHandoff(thread.id as ThreadId, target);
  const [checkout, setCheckout] = useState<"same" | "newWorktree" | null>(null);
  const briefingId = useId();

  const p = h.preview;
  const where =
    checkout ?? (p && !p.sameCheckoutAllowed && p.newWorktreeAllowed ? "newWorktree" : "same");
  const whereAllowed = p
    ? where === "same"
      ? p.sameCheckoutAllowed
      : p.newWorktreeAllowed
    : false;
  const provider = providers.find((x) => x.id === target?.provider);
  const name = target ? agentName(models.get(target.provider), target.model) : "another model";
  const blocked = blockedBy(h, whereAllowed, where);

  const change = (next: Partial<BindingInput>) => {
    if (!target) return;
    const prov = providers.find((x) => x.id === (next.provider ?? target.provider));
    if (!prov) return;
    const access = thread.binding.accessLevel as AccessLevel;
    const t = targetOn(prov, models.get(prov.id) ?? [], access, {
      model: next.model ?? (next.provider ? undefined : target.model),
      effort: next.effort === undefined ? target.effort : next.effort,
    });
    if (t) setChosen(next.permissionMode ? { ...t, permissionMode: next.permissionMode } : t);
  };

  const go = async () => {
    const id = await h.start(where);
    if (id) onStarted(id);
  };

  return (
    <div className={styles.body}>
      <div className={styles.field}>
        <span className={styles.label}>Continue on</span>
        <div className={styles.chips}>
          {target ? (
            <>
              <ModelPicker providers={providers} models={models} value={target} onChange={change} />
              <AccessPicker
                provider={provider}
                permissionMode={target.permissionMode}
                onChange={(permissionMode) => change({ permissionMode })}
              />
            </>
          ) : (
            <span className={styles.quiet}>
              {providers.length ? "Loading models…" : "No provider is ready to continue on."}
            </span>
          )}
        </div>
      </div>

      <fieldset className={styles.field}>
        <legend className={styles.label}>Where it works</legend>
        <div className={styles.choices}>
          <Choice
            checked={where === "same"}
            disabled={!p?.sameCheckoutAllowed}
            title="This checkout"
            hint={
              p && !p.sameCheckoutAllowed
                ? "Not now: the thread is working, or another writer holds its checkout."
                : "The new attempt takes over the files as they are. This thread becomes read-only."
            }
            onPick={() => setCheckout("same")}
          />
          <Choice
            checked={where === "newWorktree"}
            disabled={!p?.newWorktreeAllowed}
            title="New worktree"
            hint={
              p && !p.newWorktreeAllowed
                ? "Needs a Git checkout with a commit to branch from."
                : "A copy of the files as they are now, uncommitted edits included. This thread stays open."
            }
            onPick={() => setCheckout("newWorktree")}
          />
        </div>
      </fieldset>

      <div className={styles.field}>
        <div className={styles.briefHead}>
          <label htmlFor={briefingId} className={styles.label}>
            Briefing
          </label>
          {p && (
            <span className={styles.quiet}>
              From{" "}
              {p.sections
                .filter((s) => s.included)
                .map((s) => s.title)
                .join(" · ")}
            </span>
          )}
          {h.edited && (
            <button type="button" className={styles.linkBtn} onClick={h.reset}>
              Undo my edits
            </button>
          )}
        </div>
        <textarea
          id={briefingId}
          className={styles.briefing}
          value={h.briefing}
          disabled={!p}
          placeholder={h.loading ? "Writing the briefing from the thread's records…" : ""}
          spellCheck={false}
          onChange={(e) => h.edit(e.target.value)}
        />
      </div>

      {h.loadError && (
        <Notice
          title="Mythra couldn't write the briefing"
          body={h.loadError}
          action={{ label: "Try again", run: () => void h.rebuild(), busy: h.loading }}
        />
      )}
      {h.refusal && (
        <RefusalNotice
          refusal={h.refusal}
          edited={h.edited}
          busy={h.loading}
          rebuild={() => void h.rebuild()}
        />
      )}
      {!h.refusal && p?.sourceBusy && (
        <Notice
          title="This thread is still working"
          body="Hand off once it stops. Then rebuild the briefing, so it includes what it did."
          action={{ label: "Rebuild briefing", run: () => void h.rebuild(), busy: h.loading }}
        />
      )}

      <div className={styles.actions}>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="key"
          busy={h.starting}
          disabled={!!blocked || h.starting}
          {...(blocked ? { tip: blocked } : {})}
          onClick={() => void go()}
        >
          {provider && name !== "another model" ? `Continue on ${name}` : "Continue"}
        </Button>
      </div>
    </div>
  );
}

/** Why Continue can't go now, in words, or undefined. */
function blockedBy(
  h: ReturnType<typeof useHandoff>,
  whereAllowed: boolean,
  where: "same" | "newWorktree",
): string | undefined {
  if (!h.preview) return h.loading ? "Writing the briefing…" : "No briefing yet";
  if (h.refusal) return "Rebuild the briefing first";
  if (h.preview.sourceBusy) return "The thread is still working";
  if (!whereAllowed) return where === "same" ? "This checkout isn't free" : "No worktree possible";
  if (!h.briefing.trim()) return "The briefing is empty";
  return undefined;
}

function defaultTarget(
  providers: readonly Provider[],
  models: ReadonlyMap<string, readonly ModelInfo[]>,
  thread: Thread,
): Target | null {
  const p = suggestProvider(providers, thread.binding.provider);
  const list = p ? models.get(p.id) : undefined;
  if (!p || !list?.length) return null;
  return (
    targetOn(p, list, thread.binding.accessLevel as AccessLevel, {
      effort: thread.binding.effort,
    }) ?? null
  );
}

function Choice({
  checked,
  disabled,
  title,
  hint,
  onPick,
}: {
  checked: boolean;
  disabled: boolean;
  title: string;
  hint: string;
  onPick: () => void;
}) {
  return (
    <label className={styles.choice} data-disabled={disabled || undefined}>
      <input
        type="radio"
        name="handoff-checkout"
        checked={checked && !disabled}
        disabled={disabled}
        onChange={onPick}
      />
      <span>
        <span className={styles.choiceTitle}>{title}</span>
        <span className={styles.choiceHint}>{hint}</span>
      </span>
    </label>
  );
}

const STALE_WHY: Record<string, string> = {
  ran: "it ran again after this briefing was written",
  files: "its files changed after this briefing was written",
  unknown: "it changed after this briefing was written",
};

function RefusalNotice({
  refusal,
  edited,
  busy,
  rebuild,
}: {
  refusal: Refusal;
  edited: boolean;
  busy: boolean;
  rebuild: () => void;
}) {
  const replaces = edited ? " Rebuilding replaces your edits." : "";
  if (refusal.kind === "stale") {
    return (
      <Notice
        title="Not handed off: the thread changed"
        body={`Nothing was sent, because ${STALE_WHY[refusal.reason]}. Rebuild the briefing to hand off what's there now.${replaces}`}
        action={{ label: "Rebuild briefing", run: rebuild, busy }}
      />
    );
  }
  if (refusal.kind === "busy") {
    return (
      <Notice
        title="Not handed off: the thread is working"
        body={`Nothing was sent. Hand off once it and its agents stop, then rebuild the briefing.${replaces}`}
        action={{ label: "Rebuild briefing", run: rebuild, busy }}
      />
    );
  }
  return (
    <Notice
      title="Not handed off"
      body={`${refusal.message}. Rebuild the briefing to try again.${replaces}`}
      action={{ label: "Rebuild briefing", run: rebuild, busy }}
    />
  );
}

function Notice({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action: { label: string; run: () => void; busy: boolean };
}) {
  return (
    <div className={styles.notice} role="alert">
      <div className={styles.noticeText}>
        <strong>{title}</strong>
        <span>{body}</span>
      </div>
      <Button size="sm" busy={action.busy} onClick={action.run}>
        {action.label}
      </Button>
    </div>
  );
}

// About › Done when: each criterion, how it was proven, and its action (Re-run for a command bound
// to a check, Sign off for a statement or a manual check), then Add a criterion. Actions show only
// when the engine serves them (the `criteria` and `checks` capabilities); otherwise the section
// still shows what's pinned and says plainly what it can't do yet.
import type { EntityOf } from "@mythra/client";
import type { CheckId, CriterionId, TaskId, ThreadId } from "@mythra/protocol";
import { type FormEvent, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { useSelector } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import styles from "./about.module.css";
import { useCapability, useCriteria } from "./data.ts";
import { CriterionText } from "./Footnotes.tsx";
import { type Criterion, criterionState, latestEvaluation } from "./words.ts";

type Thread = EntityOf<"thread">;

export function DoneWhen({ thread }: { thread: Thread }) {
  const { criteria, evaluations } = useCriteria(thread.taskId, thread.id);
  const pinning = useCapability("criteria");
  const checks = useCapability("checks");
  const tree = useSelector((s) =>
    thread.latestReceiptId ? s.entities.receipt.get(thread.latestReceiptId)?.tree : undefined,
  );
  const rows = criteria.map((c) => ({
    c,
    state: criterionState(c, latestEvaluation(c, evaluations, thread.id)),
  }));
  const met = rows.filter((r) => r.state.met).length;
  const readOnly = thread.state !== "open";
  return (
    <section className={styles.sec} aria-label="Done when">
      <div className={styles.secHead}>
        <span>Done when</span>
        {rows.length > 0 && (
          <span className={styles.meta}>
            {met} of {rows.length} met
          </span>
        )}
      </div>
      {rows.length === 0 && (
        <p className={styles.none}>
          Nothing pinned. Say what done means, and checks prove it before the thread lands.
        </p>
      )}
      {rows.map(({ c, state }) => (
        <div key={c.id} className={styles.row}>
          <StateGlyph kind={state.glyph} label={state.label} />
          <div className={styles.main}>
            <div className={styles.t}>
              <CriterionText criterion={c} />
            </div>
            <div className={styles.d}>{state.detail}</div>
          </div>
          <div className={styles.acts}>
            {c.kind === "command" && c.checkId && checks && !readOnly && (
              <Rerun threadId={thread.id} checkId={c.checkId} />
            )}
            {c.kind !== "command" && !state.met && pinning && !readOnly && (
              <SignOff criterion={c} threadId={thread.id} tree={tree} />
            )}
          </div>
        </div>
      ))}
      {!readOnly && <AddCriterion taskId={thread.taskId} allowed={pinning} />}
    </section>
  );
}

function Rerun({ threadId, checkId }: { threadId: ThreadId; checkId: CheckId }) {
  const run = useCommand("checks.run");
  return (
    <Button
      variant="ghost"
      size="sm"
      busy={run.pending}
      disabled={run.disabled}
      tip={run.error ?? "Run its check again on the current files"}
      onClick={() => void run.run({ threadId, checkIds: [checkId] })}
    >
      Re-run
    </Button>
  );
}

function SignOff({
  criterion,
  threadId,
  tree,
}: {
  criterion: Criterion;
  threadId: ThreadId;
  tree: string | undefined;
}) {
  const sign = useCommand("criteria.signOff");
  return (
    <Button
      size="sm"
      busy={sign.pending}
      disabled={sign.disabled || !tree}
      tip={
        sign.error ??
        (tree
          ? "Say it's met, for the files as they are now"
          : "Nothing to sign off yet: the agent hasn't finished a run")
      }
      onClick={() =>
        tree && void sign.run({ criterionId: criterion.id as CriterionId, threadId, tree })
      }
    >
      Sign off
    </Button>
  );
}

function AddCriterion({ taskId, allowed }: { taskId: TaskId; allowed: boolean }) {
  const pin = useCommand("criteria.pin");
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value) return;
    if (await pin.run({ taskId, kind: "statement", text: value })) {
      setText("");
      setEditing(false);
    }
  };
  if (!editing) {
    return (
      <Button
        variant="ghost"
        size="sm"
        icon="plus"
        className={styles.add}
        disabled={!allowed}
        {...(allowed ? {} : { tip: "This engine can't pin criteria yet" })}
        onClick={() => setEditing(true)}
      >
        Add a criterion
      </Button>
    );
  }
  return (
    <>
      <form className={styles.edit} onSubmit={submit}>
        <input
          // biome-ignore lint/a11y/noAutofocus: the field is what the click asked for
          autoFocus
          className={styles.input}
          aria-label="What does done mean?"
          placeholder="What does done mean?"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setEditing(false);
            }
          }}
        />
        <Button size="sm" type="submit" busy={pin.pending} disabled={pin.disabled || !text.trim()}>
          Add
        </Button>
      </form>
      {pin.error && <p className={styles.err}>{pin.error}</p>}
    </>
  );
}

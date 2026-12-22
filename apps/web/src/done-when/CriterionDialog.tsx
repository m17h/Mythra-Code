// Say what done means: add a criterion, or change one (product.md §2.3). What it says is checked by
// a command, or by you; the dialog says which before anything is pinned. A command that isn't one of
// the project's checks becomes one, for this task only, so pinning it is approving it to run here.
import type { CallArgs } from "@mythra/client";
import {
  type CheckId,
  CRITERION_TEXT_MAX,
  type CriterionId,
  type ItemId,
  type TaskId,
} from "@mythra/protocol";
import { type FormEvent, useMemo, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { useSelector } from "../data/hooks.ts";
import { byText } from "../locale.ts";
import { useThreadEntity } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Segmented } from "../ui/Field.tsx";
import styles from "./doneWhen.module.css";
import { type CheckDef, type Criterion, plainly } from "./model.ts";
import type { Draft } from "./open.ts";

type Kind = Draft["kind"];

const KINDS: readonly { value: Kind; label: string }[] = [
  { value: "statement", label: "Statement" },
  { value: "command", label: "Command" },
  { value: "manual", label: "Manual check" },
];
const HINT: Record<Kind, string> = {
  statement: "Something that must be true. It counts once you sign it off.",
  command: "It passes when the command exits with 0.",
  manual: "Something you try yourself, like a page or a shortcut. It counts once you sign it off.",
};
const PLACEHOLDER: Record<Kind, string> = {
  statement: "Queued messages survive a restart",
  command: "pnpm test queue",
  manual: "The queue shows both messages after I restart the app",
};
const FORM = "done-when-criterion";

/** The project's own checks, by name: not one made for some task's criterion. */
function useProjectChecks(projectId: string | undefined): readonly CheckDef[] {
  const defs = useSelector((s) => s.entities.checkDefinition);
  return useMemo(
    () =>
      [...defs.values()]
        .filter((d) => d.projectId === projectId && !d.taskId && d.state !== "disabled")
        .sort((a, b) => byText(a.name, b.name)),
    [defs, projectId],
  );
}

export function CriterionDialog({
  threadId,
  open,
  onClose,
  draft,
  criterion,
}: {
  threadId: string;
  open: boolean;
  onClose: () => void;
  draft: Draft;
  /** The one to change; without it, a new one. */
  criterion?: Criterion | undefined;
}) {
  const thread = useThreadEntity(threadId);
  const pin = useCommand("criteria.pin");
  const edit = useCommand("criteria.edit");
  const [kind, setKind] = useState<Kind>(draft.kind);
  const [text, setText] = useState(draft.text);
  const checks = useProjectChecks(thread?.projectId);
  // A command is one line: a check runs it as one.
  const value = kind === "command" ? text.replace(/\s*\r?\n\s*/g, " ").trim() : text.trim();
  const own = kind === "command" ? checks.find((c) => c.command === value) : undefined;
  const sending = criterion ? edit : pin;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!value || !thread) return;
    const checkId = own ? { checkId: own.id as CheckId } : {};
    const done = criterion
      ? await edit.run(
          { criterionId: criterion.id as CriterionId, text: value, ...checkId },
          { expectRev: criterion.rev },
        )
      : await pin.run({
          taskId: thread.taskId as TaskId,
          kind,
          text: value,
          ...checkId,
          ...(draft.sourceItemId ? { sourceItemId: draft.sourceItemId as ItemId } : {}),
        } satisfies CallArgs<"criteria.pin">);
    if (done) onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={criterion ? "Edit what done means" : "Add to Done when"}
      description={
        criterion
          ? "What was found so far was about the old text, so it stops counting. It stays in the history."
          : "What must be true before this is done, for every attempt at the task."
      }
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="key"
            type="submit"
            form={FORM}
            busy={sending.pending}
            disabled={sending.disabled || !value}
          >
            {criterion ? "Save" : "Add"}
          </Button>
        </>
      }
    >
      <form id={FORM} className={styles.form} onSubmit={submit}>
        {!criterion && (
          <Segmented label="What kind" options={KINDS} value={kind} onChange={setKind} />
        )}
        <textarea
          data-autofocus=""
          data-command={kind === "command" || undefined}
          className={styles.area}
          aria-label="What done means"
          rows={kind === "command" ? 1 : 3}
          maxLength={CRITERION_TEXT_MAX}
          spellCheck={kind !== "command"}
          placeholder={PLACEHOLDER[kind]}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            // One line needs no new line, and a longer text sends with Ctrl+Enter, like a message.
            if (e.key !== "Enter" || (kind !== "command" && !e.ctrlKey && !e.metaKey)) return;
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }}
        />
        {kind === "command" && checks.length > 0 && (
          <div className={styles.picks}>
            <span>This project's checks</span>
            {checks.map((c) => (
              <button
                key={c.id}
                type="button"
                className={styles.pick}
                aria-pressed={c === own}
                data-tip={c.name}
                onClick={() => setText(c.command)}
              >
                {c.command}
              </button>
            ))}
          </div>
        )}
        <p className={styles.hint}>
          {HINT[kind]}
          {kind === "command" &&
            (own
              ? " This project already runs it after each turn."
              : " Mythra runs it on this computer after each of this task's turns, and for no other task.")}
        </p>
        {sending.error && (
          <p className={styles.problem} role="alert">
            {plainly(sending.error)}
          </p>
        )}
      </form>
    </Dialog>
  );
}

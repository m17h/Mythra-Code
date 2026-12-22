// Writing a finding, under the lines it's about (product.md §2.6). One press adds it once, to the
// Receipt on screen; a refusal keeps what you wrote.
import type { ReceiptId, ThreadId } from "@mythra/protocol";
import { FINDING_BODY_MAX } from "@mythra/protocol";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { plainly } from "../done-when/model.ts";
import { Button } from "../ui/Button.tsx";
import { Segmented } from "../ui/Field.tsx";
import styles from "./Diff.module.css";
import { rangeWords } from "./diff.ts";
import type { Draft, Note } from "./draft.ts";
import { SEVERITIES } from "./findings.ts";

export function FindingForm({
  draft,
  leave,
  done,
}: {
  draft: Draft;
  /** Back to the line it's on, with the form still open. */
  leave: () => void;
  /** Added, or dropped. */
  done: () => void;
}) {
  const add = useCommand("findings.add");
  const area = useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = useState<Note>(draft.note);
  const { range, path, threadId } = draft;
  const change = (next: Partial<Note>) => {
    Object.assign(draft.note, next);
    setNote({ ...draft.note });
  };
  // Also when it moves to other lines, with what's typed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus follows the lines
  useEffect(() => area.current?.focus({ preventScroll: true }), [range]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const receipt = draft.columns.find((c) => c.thread.id === threadId)?.receipt;
    if (!receipt || !note.body.trim()) return;
    const added = await add.run({
      threadId: threadId as ThreadId,
      receiptId: receipt.id as ReceiptId,
      path,
      ...range,
      severity: note.severity,
      body: note.body.trim(),
    });
    if (added) done();
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
    if (e.key !== "Escape") return;
    // Esc never takes away what you wrote: with text it only leaves the field.
    e.stopPropagation();
    if (note.body.trim()) leave();
    else done();
  };
  const where = rangeWords(range);
  return (
    <form className={styles.form} onSubmit={submit}>
      <span className={styles.where}>
        On {where} of {path}
      </span>
      <textarea
        ref={area}
        className={styles.area}
        aria-label={`Finding on ${where}`}
        placeholder="What should change here?"
        spellCheck
        rows={3}
        maxLength={FINDING_BODY_MAX}
        value={note.body}
        onChange={(e) => change({ body: e.target.value })}
        onKeyDown={onKey}
      />
      {add.error && (
        <p className={styles.problem} role="alert">
          Not added. {plainly(add.error)}
        </p>
      )}
      <span className={styles.formEnd}>
        <Segmented
          size="sm"
          label="How much it matters"
          options={SEVERITIES}
          value={note.severity}
          onChange={(severity) => change({ severity })}
        />
        <Button size="sm" variant="ghost" className={styles.cancel} onClick={done}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="key"
          type="submit"
          kbd="Ctrl+Enter"
          tip="Add finding"
          busy={add.pending}
          disabled={add.disabled || !note.body.trim()}
        >
          Add finding
        </Button>
      </span>
    </form>
  );
}

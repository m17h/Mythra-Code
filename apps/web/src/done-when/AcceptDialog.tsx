// Accept a failure (product.md §2.7): you go on with it, and say why. It's never a pass: the line
// keeps its ✕, the count leaves it out, and it ends with the files it was about.
import type { CriterionId, ThreadId } from "@mythra/protocol";
import { type FormEvent, useRef, useState } from "react";
import { useClient } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { TextField } from "../ui/Field.tsx";
import styles from "./doneWhen.module.css";
import { CriterionText } from "./Lines.tsx";
import type { Criterion } from "./model.ts";
import { refusal, treeSeen } from "./useActs.ts";

const FORM = "done-when-accept";

export function AcceptDialog({
  threadId,
  criterion,
  open,
  onClose,
}: {
  threadId: string;
  criterion: Criterion;
  open: boolean;
  onClose: () => void;
}) {
  const client = useClient();
  const lock = useRef(false);
  const [reason, setReason] = useState("");
  const [state, setState] = useState<{ sending?: boolean; error?: string }>({});
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!reason.trim() || lock.current) return;
    lock.current = true;
    setState({ sending: true });
    try {
      const tree = await treeSeen(client, threadId);
      const on = { criterionId: criterion.id as CriterionId, threadId: threadId as ThreadId, tree };
      await client.call(
        "criteria.override",
        { ...on, reason: reason.trim() },
        { expectRev: criterion.rev },
      );
      onClose();
    } catch (err) {
      setState({ error: refusal(err) });
    } finally {
      lock.current = false;
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Accept this failure?"
      description={
        <>
          <span className={styles.said}>
            <span>
              <CriterionText criterion={criterion} />
            </span>
          </span>
          It stays marked as failed and never counts as met. Your reason shows beside it, until the
          files change.
        </>
      }
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="key"
            type="submit"
            form={FORM}
            busy={state.sending === true}
            disabled={!reason.trim() || state.sending === true}
          >
            Accept the failure
          </Button>
        </>
      }
    >
      <form id={FORM} className={styles.form} onSubmit={submit}>
        <TextField
          data-autofocus=""
          label="Why is it fine?"
          placeholder="It fails on main too, see #212"
          spellCheck
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          error={state.error}
        />
      </form>
    </Dialog>
  );
}

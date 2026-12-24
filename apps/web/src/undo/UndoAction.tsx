// Undo this turn (decisions/0010, PLAN M3.28): a quiet action beside each of your messages whose
// turn finished in a Git checkout, shown on hover and on keyboard focus. It opens a confirm that
// lists the files that change, says when the turns after it are undone too, and warns before it
// replaces changes made outside the turns. Nothing changes until Undo is pressed, and the
// conversation stays as it is: only files go back.
import type { ThreadId, TurnId } from "@mythra/protocol";
import { type ReactNode, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useSelector } from "../data/hooks.ts";
import { useCapability, useThreadEntity } from "../thread-about/data.ts";
import { Icon } from "../timeline/icons.tsx";
import { Button, IconButton } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { useToast } from "../ui/Toast.tsx";
import styles from "./undo.module.css";
import { offersUndo, type UndoPreview, useUndo } from "./useUndo.ts";

const CHANGE: Record<string, string> = {
  restore: "comes back",
  remove: "removed",
  revert: "changed back",
};

const BLOCKED: Record<string, string> = {
  turn: "A turn is running in this thread. Undo when it ends.",
  checks: "Checks are running for this thread. Undo when they finish.",
  run: "The app is running from this checkout (Run). Stop it to undo.",
  subagent: "A sub-agent is working in this checkout. Undo when it's done.",
  busy: "Another task is using this checkout. Undo when it's free.",
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** How the confirm names a turn: its message's first line, shortened at a word where it can be. */
function quote(text: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0] ?? "";
  if (!line) return "this turn";
  if (line.length <= 40) return `“${line}”`;
  const cut = line.slice(0, 39);
  const space = cut.lastIndexOf(" ");
  return `“${(space > 20 ? cut.slice(0, space) : cut).trimEnd().replace(/[.,;:]$/, "")}…”`;
}

/** Your message's line: the bubble (`children`), with its quiet actions beside it. */
export function MessageLine({
  threadId,
  turnId,
  text,
  action,
  children,
}: {
  threadId: string;
  turnId: string | null;
  text: string;
  /** What else you can do with it, before undo. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={styles.line}>
      <span className={styles.actions}>
        {action}
        {turnId && <UndoAction threadId={threadId} turnId={turnId} label={quote(text)} />}
      </span>
      {children}
    </div>
  );
}

/** The action on one of your messages; absent where undo isn't offered (see `offersUndo`). */
function UndoAction({
  threadId,
  turnId,
  label,
}: {
  threadId: string;
  turnId: string;
  /** How the confirm names the turn: its message, shortened. */
  label: string;
}) {
  const thread = useThreadEntity(threadId);
  const turn = useSelector((s) => s.entities.turn.get(turnId));
  const served = useCapability("undo");
  const allowed = useCanCall("turn.undo");
  const [open, setOpen] = useState(false);
  if (!served || !allowed || !thread || !turn || !offersUndo(thread, turn)) return null;
  return (
    <>
      <IconButton
        icon="undo"
        size="sm"
        label="Undo this turn"
        tip="Undo this turn's file changes"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      />
      <UndoDialog
        open={open}
        onClose={() => setOpen(false)}
        threadId={threadId as ThreadId}
        turnId={turnId as TurnId}
        label={label}
      />
    </>
  );
}

function UndoDialog({
  open,
  onClose,
  threadId,
  turnId,
  label,
}: {
  open: boolean;
  onClose: () => void;
  threadId: ThreadId;
  turnId: TurnId;
  label: string;
}) {
  const u = useUndo(threadId, turnId, open);
  const toast = useToast();
  const p = u.preview;
  const files = p?.totalFiles ?? 0;
  const later = p?.laterTurns ?? 0;
  const go = async () => {
    const r = await u.undo();
    if (!r) return;
    onClose();
    const what =
      r.files > 0 ? `Undid ${count(r.files, "file")}` : `Canceled the ${p?.callsOff ?? "merge"}`;
    toast({ text: `${what}. Redo is on its note in the thread.` });
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      alert
      title={`Undo ${label}?`}
      description={
        <>
          Puts the files back as they were before this message
          {later > 0 ? `, and undoes the ${count(later, "turn")} after it too` : ""}. The
          conversation stays as it is.
        </>
      }
      actions={
        <>
          <Button data-autofocus="" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="key"
            busy={u.undoing}
            disabled={!p || p.blocked !== null || (files === 0 && !p.callsOff) || u.undoing}
            onClick={() => void go()}
          >
            {files > 0 ? `Undo ${count(files, "file")}` : "Undo"}
          </Button>
        </>
      }
    >
      {u.loadError ? (
        <p className={styles.error} role="alert">
          {u.loadError}
        </p>
      ) : p ? (
        <Preview p={p} />
      ) : (
        <p className={styles.quiet} aria-busy="true">
          Looking at the files…
        </p>
      )}
      {u.refusal && (
        <p className={styles.error} role="alert">
          {u.refusal}
        </p>
      )}
    </Dialog>
  );
}

function Preview({ p }: { p: UndoPreview }) {
  const more = p.totalFiles - p.files.length;
  return (
    <>
      {p.blocked && (
        <p className={styles.warn} role="status">
          <Icon name="clock" className={styles.glyph} />
          <span>{BLOCKED[p.blocked] ?? "Undo can't run right now."}</span>
        </p>
      )}
      {p.totalFiles === 0 ? (
        <p className={styles.quiet}>
          The files are already as they were before it
          {p.callsOff ? "." : ", so there's nothing to undo."}
        </p>
      ) : (
        <div className={styles.section}>
          <div className={styles.head}>{count(p.totalFiles, "file")} will change</div>
          <ul className={styles.files}>
            {p.files.map((f) => (
              <li key={f.path} className={styles.file}>
                <span className={styles.path} title={f.path}>
                  {f.path}
                </span>
                <span className={styles.change}>
                  {CHANGE[f.change] ?? "changes"}
                  {f.edited && (
                    <>
                      {" · "}
                      <span className={styles.edited}>has other edits</span>
                    </>
                  )}
                </span>
              </li>
            ))}
            {more > 0 && <li className={styles.more}>and {count(more, "more file")}</li>}
          </ul>
        </div>
      )}
      {p.edited > 0 && (
        <p className={styles.warn}>
          <Icon name="alert" className={styles.glyph} />
          <span>
            {p.edited === 1 ? "1 file was" : `${p.edited} files were`} also changed outside these
            turns, by you or another task. Undo replaces those changes too; Redo brings them back.
          </span>
        </p>
      )}
      {p.totalKept > 0 && <Kept p={p} />}
      {p.staged > 0 && (
        <p className={styles.note}>
          <Icon name="info" className={styles.glyph} />
          <span>
            {p.staged === 1 ? "1 file has" : `${p.staged} files have`} changes staged in Git. Undo
            changes only the files, so Git still shows those as staged.
          </span>
        </p>
      )}
      {p.callsOff && (
        <p className={styles.note}>
          <Icon name="info" className={styles.glyph} />
          <span>
            {p.laterTurns > 0 ? "These turns" : "This turn"} started a Git {p.callsOff} and didn't
            finish it. Undo cancels the {p.callsOff} too; Redo brings it back.
          </span>
        </p>
      )}
      {p.headMoved && (
        <p className={styles.note}>
          <Icon name="info" className={styles.glyph} />
          <span>
            Commits made since then stay.{p.callsOff ? "" : " Undo changes only the files."}
          </span>
        </p>
      )}
    </>
  );
}

function Kept({ p }: { p: UndoPreview }) {
  const shown = p.kept.slice(0, 3);
  const rest = p.totalKept - shown.length;
  return (
    <p className={styles.note}>
      <Icon name="check" className={styles.glyph} />
      <span>
        {p.totalKept === 1
          ? "1 other changed file stays"
          : `${p.totalKept} other changed files stay`}{" "}
        as {p.totalKept === 1 ? "it is" : "they are"}, since no turn here changed{" "}
        {p.totalKept === 1 ? "it" : "them"}:{" "}
        {shown.map((k, i) => (
          <span key={k}>
            {i > 0 && ", "}
            <code>{k}</code>
          </span>
        ))}
        {rest > 0 ? ` and ${rest} more` : ""}.
      </span>
    </p>
  );
}

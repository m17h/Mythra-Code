// The plan's composer: what's picked, a note for the agents, what's left to run them on, model, access
// and account, and one button that says what it sends. What they may cost is agreed to first (M4.6).
// At rest it's one line that says how it works.
import { PLAN_LIMITS } from "@mythra/protocol";
import type { Ref } from "react";
import composer from "../composer/Composer.module.css";
import { BindingChips } from "../composer/NewBinding.tsx";
import { Note } from "../composer/parts.tsx";
import { Button, Kbd } from "../ui/Button.tsx";
import { Headroom } from "../usage/Headroom.tsx";
import { StartNotice } from "../usage/StartCheck.tsx";
import { type Board, type Item, notParallel } from "./model.ts";
import { nameOf } from "./names.ts";
import styles from "./SendBar.module.css";
import type { Send } from "./useSend.ts";

/** Names shown before "and 3 more". */
const NAMES = 6;

export function SendBar({
  ref,
  send: s,
  board,
  picked,
  nothing,
  clear,
}: {
  ref: Ref<HTMLDivElement>;
  send: Send;
  board: Board;
  picked: readonly Item[];
  /** To do is empty. */
  nothing: boolean;
  clear: () => void;
}) {
  const waits = picked.length > 0 ? s.why : undefined;
  const alone = notParallel(board, picked).map((i) => nameOf(i, 24));
  return (
    <div ref={ref} className={styles.bar}>
      {picked.length > 0 ? (
        <Box send={s} picked={picked} clear={clear} />
      ) : (
        !nothing && <Rest blocked={board.blocked} />
      )}
      {(waits !== undefined ||
        alone.length > 0 ||
        s.refused.length > 0 ||
        s.error !== undefined) && (
        <div className={composer.notes}>
          {waits !== undefined && <Note>{waits}</Note>}
          {alone.length > 0 && (
            <Note>
              {alone.length === 1
                ? `${alone[0]} isn't marked [P] in the plan, so it may depend on the others.`
                : `${alone.join(", ")} aren't marked [P] in the plan, so they may depend on each other.`}
            </Note>
          )}
          {s.refused.map((r) => (
            <Note key={r} tone="error" dismiss={s.dismiss}>
              Not sent: {r}
            </Note>
          ))}
          {s.error !== undefined && (
            <Note tone="error" dismiss={s.dismiss}>
              {s.error}
            </Note>
          )}
        </div>
      )}
    </div>
  );
}

function Rest({ blocked }: { blocked: string | null }) {
  return (
    <div className={styles.rest}>
      <span>
        {blocked ??
          "Pick items to send them to agents. Each one gets a thread and a worktree of its own."}
      </span>
      {blocked === null && (
        <span className={styles.keys} aria-hidden="true">
          <Kbd keys="↑" />
          <Kbd keys="↓" /> move <Kbd keys="Space" /> pick
        </span>
      )}
    </div>
  );
}

function Box({
  send: s,
  picked,
  clear,
}: {
  send: Send;
  picked: readonly Item[];
  clear: () => void;
}) {
  const names = picked.map((i) => nameOf(i, 24));
  const one = picked.length === 1;
  return (
    <div className={`${composer.box} ${styles.box}`} data-away={s.away || undefined}>
      <div className={styles.picked}>
        <span className={styles.names}>
          {names.slice(0, NAMES).join(", ")}
          {names.length > NAMES && ` and ${names.length - NAMES} more`}
        </span>
        <Button size="sm" variant="ghost" disabled={s.sending} onClick={clear}>
          Clear
        </Button>
      </div>
      <textarea
        className={`${composer.field} ${styles.field}`}
        rows={1}
        value={s.note}
        maxLength={PLAN_LIMITS.noteChars}
        placeholder={
          one
            ? "Add a note for the agent, or send it as it is"
            : "Add a note for every agent, or send them as they are"
        }
        aria-label="Note for the agents"
        spellCheck
        onChange={(e) => s.setNote(e.target.value)}
      />
      {s.choice.provider && s.choice.binding && (
        <div className={styles.room}>
          <Headroom provider={s.choice.provider} account={s.choice.binding.account} />
          <StartNotice gate={s.start} yes={one ? "Send it anyway" : "Send them anyway"} plain />
        </div>
      )}
      <div className={composer.row}>
        <BindingChips choice={s.choice} disabled={s.away ? "Waiting for the engine" : undefined} />
        <span className={composer.spacer} />
        <Button
          variant="key"
          busy={s.sending}
          disabled={s.sending || s.why !== undefined || s.start.waits}
          tip={
            one
              ? "Starts a thread in a new worktree"
              : "Starts a thread for each, in a new worktree of its own"
          }
          kbd="Ctrl+Enter"
          onClick={s.send}
        >
          {one ? `Send ${names[0]}` : `Send ${picked.length} items`}
        </Button>
      </div>
    </div>
  );
}

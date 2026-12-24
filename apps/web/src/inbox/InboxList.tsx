import type { EntityOf } from "@mythra/client";
import { age } from "../frame/threads.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import type { HeldActions } from "./data.ts";
import flow from "./Flow.module.css";
import { HeldBody, type HeldMessage } from "./HeldBody.tsx";
import styles from "./Inbox.module.css";
import { ROW_KEYS, type RowAction } from "./keys.ts";
import { type DeskEntry, FOLD, isUnseen, rowWords, type SectionKind } from "./model.ts";
import { type CardKeys, RequestBody } from "./RequestCard.tsx";
import { RowMenu } from "./RowMenu.tsx";

export interface RowContext {
  selected: string | null;
  now: number;
  projectName: (projectId: string) => string;
  request: (entry: DeskEntry) => EntityOf<"request"> | undefined;
  /** The message a held thread waits with, once its thread is loaded. */
  message: (entry: DeskEntry) => HeldMessage | null;
  live: (entry: DeskEntry) => boolean;
  select: (id: string) => void;
  /** Does it, or says on the row why it can't be done. */
  act: (row: DeskEntry, action: RowAction) => void;
  /** Why an action can't be used on a row now, or null. */
  off: (row: DeskEntry, action: RowAction) => string | null;
  /** Why the last thing asked of a row wasn't done, until the selection moves on. */
  note: { id: string; text: string } | null;
  bindKeys: (keys: CardKeys | null) => void;
  /** The user picked the selected row, or has had a moment to see it (view.ts). */
  seen: () => boolean;
  /** Deliver or dismiss a `childResultsHeld` entry's results. */
  held: HeldActions;
}

interface ListProps {
  kind: SectionKind;
  title: string;
  rows: readonly DeskEntry[];
  ctx: RowContext;
}

/** A section: its head with a count, then its rows. Appears only when it has something. */
export function Section({ kind, title, rows, ctx }: ListProps) {
  if (rows.length === 0) return null;
  return (
    <section className={styles.section} aria-labelledby={`inbox-${kind}`}>
      <h2 className={styles.sectionHead} id={`inbox-${kind}`} data-glide-row={`head:${kind}`}>
        {title}
        <span className={styles.count}>{rows.length}</span>
      </h2>
      <Rows title={title} rows={rows} ctx={ctx} />
    </section>
  );
}

/**
 * Every thread that works: nothing here waits on the user, so it's folded until it's opened, and
 * remembers that. Its head is a stop for J and K like any row.
 */
export function Working({
  rows,
  open,
  toggle,
  ctx,
}: Omit<ListProps, "kind" | "title"> & { open: boolean; toggle: () => void }) {
  if (rows.length === 0) return null;
  return (
    <section className={flow.fold} aria-label="Working">
      <button
        type="button"
        id={`inbox-row-${FOLD}`}
        className={flow.foldHead}
        data-selected={ctx.selected === FOLD || undefined}
        data-glide-row="head:working"
        aria-expanded={open}
        onClick={toggle}
      >
        <Icon name="chevron-right" size={12} />
        Working
        <span className={styles.count}>{rows.length}</span>
      </button>
      {open && (
        <div className={flow.unfold}>
          <Rows title="Working" rows={rows} ctx={ctx} />
        </div>
      )}
    </section>
  );
}

const Rows = ({ title, rows, ctx }: Omit<ListProps, "kind">) => (
  <div className={styles.list} role="listbox" aria-label={title}>
    {rows.map((row) => (
      <Row key={row.id} row={row} ctx={ctx} />
    ))}
  </div>
);

/**
 * The thread, its project and why it's here. A request or a hold opens in place as its card, so it can
 * be answered without leaving; anything else opens its thread, which is what makes it seen.
 */
function Row({ row, ctx }: { row: DeskEntry; ctx: RowContext }) {
  const words = rowWords(row);
  const on = ctx.selected === row.id;
  const needs = row.bucket === 1;
  const request = on ? ctx.request(row) : undefined;
  const waits = on ? ctx.message(row) : null;
  const card = request !== undefined || waits !== null;
  const heldError = on && row.kind === "childResultsHeld" ? ctx.held.error : undefined;
  const note = ctx.note?.id === row.id ? ctx.note.text : heldError;
  const menu = <RowMenu row={row} off={ctx.off} act={ctx.act} />;
  // The card has the question or the command itself, all of it.
  const prompt = request?.prompt;
  const shown = prompt?.kind === "question" || (prompt?.kind === "approval" && prompt.command);
  const detail = shown ? "" : words.detail;
  const body = {
    live: ctx.live(row),
    bindKeys: ctx.bindKeys,
    seen: ctx.seen,
    openThread: () => ctx.act(row, "open"),
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox's keys (J/K, Enter) drive the selection
    <div
      id={`inbox-row-${row.id}`}
      role="option"
      aria-selected={on}
      tabIndex={on ? 0 : -1}
      className={`${styles.row} ${card ? styles.req : ""}`}
      data-unseen={isUnseen(row) || undefined}
      data-glide-row={row.id}
      onClick={(e) => {
        // Its ⋯ menu lies elsewhere on the page, but a click between its items is heard here too.
        const at = e.target as HTMLElement;
        if (!e.currentTarget.contains(at) || at.closest("button")) return;
        ctx.select(row.id);
        if (!needs) ctx.act(row, "open");
      }}
    >
      {/* The row says why in words. */}
      <StateGlyph kind={words.glyph} label="" />
      <div className={styles.main}>
        <div className={styles.line}>
          <span className={`${styles.ell} ${styles.name}`} data-tip-overflow="">
            {row.title}
          </span>
          <span className={styles.project}>{ctx.projectName(row.projectId)}</span>
          <span className={styles.age}>{age(row.since, ctx.now)}</span>
          {card && <span className={flow.cardMenu}>{menu}</span>}
        </div>
        {note ? (
          <div className={`${styles.where} ${flow.note}`} role="status">
            {note}
          </div>
        ) : (
          <div className={`${styles.where} ${styles.ell}`} data-tip-overflow="">
            <span className={styles.reason}>{words.reason}</span>
            {detail && ` · ${detail}`}
          </div>
        )}
        {request && <RequestBody key={row.id} request={request} {...body} />}
        {waits && <HeldBody key={row.id} {...waits} {...body} />}
      </div>
      {!card && (
        <div className={styles.acts}>
          <Actions row={row} ctx={ctx} />
          {menu}
        </div>
      )}
    </div>
  );
}

/** What a row is likely for besides opening it, over the age; the rest is in ⋯. */
function Actions({ row, ctx }: { row: DeskEntry; ctx: RowContext }) {
  const { threadId } = row;
  if (row.kind === "childResultsHeld" && threadId) {
    const off = !ctx.held.ready(threadId);
    return (
      <>
        <Button
          size="sm"
          tabIndex={-1}
          disabled={off}
          kbd="Ctrl+Backspace"
          onClick={() => ctx.held.dismiss(threadId)}
        >
          Dismiss
        </Button>
        <Button
          size="sm"
          variant="key"
          tabIndex={-1}
          disabled={off}
          kbd="Ctrl+Enter"
          onClick={() => ctx.held.deliver(threadId)}
        >
          Deliver
        </Button>
      </>
    );
  }
  if (row.kind !== "finished") return null;
  return (
    <>
      {row.refs.receiptId && (
        <Button size="sm" tabIndex={-1} onClick={() => ctx.act(row, "receipt")}>
          Open Receipt
        </Button>
      )}
      <IconButton
        icon="check"
        size="sm"
        tabIndex={-1}
        label="Mark as seen"
        kbd={ROW_KEYS.seen}
        disabled={ctx.off(row, "seen") !== null}
        onClick={() => ctx.act(row, "seen")}
      />
    </>
  );
}

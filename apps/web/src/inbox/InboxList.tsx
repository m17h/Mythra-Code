import type { EntityOf } from "@mythra/client";
import { useCallback, useRef } from "react";
import { age } from "../frame/threads.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import type { HeldActions } from "./data.ts";
import { type Shown, useDeparting } from "./departing.ts";
import flow from "./Flow.module.css";
import { HeldBody, type HeldMessage } from "./HeldBody.tsx";
import styles from "./Inbox.module.css";
import type { RowAction } from "./keys.ts";
import type { DeskEntry } from "./model.ts";
import type { InboxRow, SectionKind } from "./order.ts";
import { type CardKeys, RequestBody } from "./RequestCard.tsx";
import { actionLabel, RowMenu } from "./RowMenu.tsx";
import { rowWords } from "./rows.ts";
import { foldId, moreId } from "./stops.ts";

export interface RowContext {
  selected: string | null;
  now: number;
  projectName: (projectId: string) => string;
  agentName: (threadId: string | undefined) => string | undefined;
  request: (entry: DeskEntry) => EntityOf<"request"> | undefined;
  /** The message a held thread waits with, once its thread is loaded. */
  message: (entry: DeskEntry) => HeldMessage | null;
  live: (entry: DeskEntry) => boolean;
  select: (id: string) => void;
  /** Does it, or says on the row why it can't be done. */
  act: (row: InboxRow, action: RowAction) => void;
  /** Why an action can't be used on a row now, or null. */
  off: (row: InboxRow, action: RowAction) => string | null;
  isPinned: (row: InboxRow) => boolean;
  /** Why the last thing asked of a row wasn't done, until the selection moves on. */
  note: { id: string; text: string } | null;
  bindKeys: (keys: CardKeys | null) => void;
  /** The user picked the selected row, or has had a moment to see it (view.ts). */
  seen: () => boolean;
  /** Deliver or dismiss a `childResultsHeld` entry's results. */
  held: HeldActions;
  /** Every row the page has, in whichever section. */
  onPage: ReadonlySet<string>;
}

/** A section: its head with a count, then its rows. Appears only when it has something. */
export function Section({
  kind,
  title,
  rows,
  ctx,
}: {
  kind: SectionKind;
  title: string;
  rows: readonly InboxRow[];
  ctx: RowContext;
}) {
  const list = useRef<HTMLDivElement>(null);
  const root = useCallback(() => list.current, []);
  const shown = useDeparting(rows, root, ctx.onPage);
  if (shown.length === 0) return null;
  return (
    <section className={styles.section} aria-labelledby={`inbox-${kind}`}>
      <h2 className={styles.sectionHead} id={`inbox-${kind}`} data-flip={`head-${kind}`}>
        {title}
        <span className={styles.count}>{rows.length}</span>
      </h2>
      <div ref={list} className={styles.list} role="listbox" aria-label={title}>
        {shown.map((s) => (
          <Row key={s.row.id} shown={s} kind={kind} ctx={ctx} />
        ))}
      </div>
    </section>
  );
}

/**
 * Running, waiting and idle: nothing here waits on the user, so it's folded until it's opened. Its
 * head is a stop for J and K like any row.
 */
export function Fold({
  kind,
  title,
  rows,
  max,
  open,
  toggle,
  more,
  ctx,
}: {
  kind: SectionKind;
  title: string;
  rows: readonly InboxRow[];
  /** How many rows show before "Show more". */
  max: number;
  open: boolean;
  toggle: () => void;
  more: () => void;
  ctx: RowContext;
}) {
  const list = useRef<HTMLDivElement>(null);
  const root = useCallback(() => list.current, []);
  const shown = useDeparting(open ? rows.slice(0, max) : NONE, root, ctx.onPage);
  const left = rows.length - max;
  if (rows.length === 0) return null;
  return (
    <section className={flow.fold} aria-label={title}>
      <button
        type="button"
        id={`inbox-row-${foldId(kind)}`}
        className={flow.foldHead}
        data-selected={ctx.selected === foldId(kind) || undefined}
        data-flip={`head-${kind}`}
        aria-expanded={open}
        onClick={toggle}
      >
        <Icon name="chevron-right" size={12} />
        {title}
        <span className={styles.count}>{rows.length}</span>
      </button>
      {open && (
        <div ref={list} className={styles.list} role="listbox" aria-label={title}>
          {shown.map((s) => (
            <Row key={s.row.id} shown={s} kind={kind} ctx={ctx} />
          ))}
        </div>
      )}
      {open && left > 0 && (
        <Button
          size="sm"
          variant="ghost"
          id={`inbox-row-${moreId(kind)}`}
          className={flow.more}
          data-selected={ctx.selected === moreId(kind) || undefined}
          onClick={more}
        >
          Show more ({left} left)
        </Button>
      )}
    </section>
  );
}

const NONE: readonly InboxRow[] = [];

function Row({ shown, kind, ctx }: { shown: Shown<InboxRow>; kind: SectionKind; ctx: RowContext }) {
  const { row, leaving } = shown;
  const { entry } = row;
  const on = !leaving && ctx.selected === row.id;
  const request = entry && ctx.request(entry);
  const words = rowWords(row, {
    project: ctx.projectName(row.projectId),
    agent: ctx.agentName(row.threadId),
    request,
  });
  const asked = on && words.request && entry && request;
  const waits = on && entry ? ctx.message(entry) : null;
  const card = asked || waits;
  const heldError = on && entry?.kind === "childResultsHeld" ? ctx.held.error : undefined;
  const note = ctx.note?.id === row.id ? ctx.note.text : heldError;
  const menu = <RowMenu row={row} pinned={ctx.isPinned(row)} off={ctx.off} act={ctx.act} />;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox's keys (J/K, Enter) drive the selection
    <div
      id={`inbox-row-${row.id}`}
      role="option"
      aria-selected={on}
      tabIndex={on ? 0 : -1}
      className={`${styles.row} ${card ? styles.req : ""}`}
      data-leaving={leaving ? "" : undefined}
      data-flip={`inbox-${row.id}`}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        ctx.select(row.id);
      }}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        ctx.act(row, "open");
      }}
    >
      {/* Under its own section's title the glyph says nothing new; pinned rows are of every kind. */}
      <StateGlyph kind={words.glyph} {...(kind === "pinned" ? {} : { label: "" })} />
      <div className={styles.main}>
        <div className={styles.line}>
          <span className={styles.ell}>
            <b>{words.bold}</b>
            {words.what && <span className={styles.what}> {words.what}</span>}
          </span>
          <span className={styles.age}>{age(row.since, ctx.now)}</span>
          {card && <span className={flow.cardMenu}>{menu}</span>}
        </div>
        {note ? (
          <div className={`${styles.where} ${flow.note}`} role="status">
            {note}
          </div>
        ) : (
          <div className={styles.where}>{words.where}</div>
        )}
        {asked && (
          <RequestBody
            request={request}
            live={ctx.live(entry)}
            bindKeys={ctx.bindKeys}
            seen={ctx.seen}
            openThread={() => ctx.act(row, "open")}
          />
        )}
        {waits && entry && (
          <HeldBody
            {...waits}
            live={ctx.live(entry)}
            bindKeys={ctx.bindKeys}
            seen={ctx.seen}
            openThread={() => ctx.act(row, "open")}
          />
        )}
      </div>
      {!card && !leaving && (
        <div className={styles.acts}>
          <MainAction row={row} ctx={ctx} />
          {menu}
        </div>
      )}
    </div>
  );
}

/** The row's one likely action, over the age (screens.md › Inbox); the rest are in ⋯. */
function MainAction({ row, ctx }: { row: InboxRow; ctx: RowContext }) {
  const { entry, section, threadId } = row;
  if (entry?.kind === "childResultsHeld" && threadId) {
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
  if (section === "needs") return null;
  const action = section === "land" ? "land" : "open";
  const why = ctx.off(row, action);
  return (
    <Button
      size="sm"
      tabIndex={-1}
      disabled={why !== null}
      {...(why === null ? {} : { tip: why })}
      onClick={() => ctx.act(row, action)}
    >
      {actionLabel(row, action, false)}
    </Button>
  );
}

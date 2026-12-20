import type { EntityOf } from "@mythra/client";
import { useCallback, useRef } from "react";
import { age } from "../frame/threads.ts";
import { Button } from "../ui/Button.tsx";
import { type GlyphKind, StateGlyph } from "../ui/StateGlyph.tsx";
import type { HeldActions } from "./data.ts";
import { type Shown, useDeparting } from "./departing.ts";
import styles from "./Inbox.module.css";
import type { DeskEntry } from "./model.ts";
import { runningWord } from "./model.ts";
import { entryPhrase } from "./phrase.ts";
import { type CardKeys, RequestBody } from "./RequestCard.tsx";

export type SectionKind = "needs" | "failed" | "review" | "running" | "followUps";

const GLYPH: Record<SectionKind, GlyphKind> = {
  needs: "needs",
  failed: "failed",
  review: "review",
  running: "working",
  followUps: "queued",
};

export interface RowContext {
  selected: string | null;
  now: number;
  projectName: (projectId: string) => string;
  agentName: (threadId: string | undefined) => string | undefined;
  request: (entry: DeskEntry) => EntityOf<"request"> | undefined;
  live: (entry: DeskEntry) => boolean;
  select: (id: string) => void;
  open: (entry: DeskEntry) => void;
  bindKeys: (keys: CardKeys | null) => void;
  /** Deliver or dismiss a `childResultsHeld` entry's results. */
  held: HeldActions;
}

/**
 * The follow-ups a thread waits on, for the row of its first entry (followups.md §7). A
 * `followUpWaiting` entry says it itself, in its detail.
 */
export function waitingLine(entry: DeskEntry): string {
  const w = entry.waitingOn ?? [];
  if (w.length === 0 || entry.kind === "followUpWaiting") return "";
  return w.length === 1 ? `Waiting on “${w[0]?.title}”` : `Waiting on ${w.length} follow-ups`;
}

/** A section: its head with a count, then its rows. Appears only when it has something. */
export function Section({
  kind,
  title,
  entries,
  ctx,
  head = true,
}: {
  kind: SectionKind;
  title: string;
  entries: readonly DeskEntry[];
  ctx: RowContext;
  /** False under a fold's toggle, which already names it. */
  head?: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  const root = useCallback(() => list.current, []);
  const shown = useDeparting(entries, root);
  if (shown.length === 0) return null;
  return (
    <section
      className={head ? styles.section : styles.folded}
      aria-labelledby={head ? `inbox-${kind}` : undefined}
      aria-label={head ? undefined : title}
    >
      {head && (
        <h2 className={styles.sectionHead} id={`inbox-${kind}`}>
          {title}
          <span className={styles.count}>{entries.length}</span>
        </h2>
      )}
      <div ref={list} className={styles.list} role="listbox" aria-label={title}>
        {shown.map((s) => (
          <Row key={s.entry.id} shown={s} kind={kind} ctx={ctx} />
        ))}
      </div>
    </section>
  );
}

function Row({ shown, kind, ctx }: { shown: Shown; kind: SectionKind; ctx: RowContext }) {
  const { entry, leaving } = shown;
  const on = !leaving && ctx.selected === entry.id;
  const request = ctx.request(entry);
  const phrase = entryPhrase(entry, request);
  const project = ctx.projectName(entry.projectId);
  let bold: string = entry.title;
  let what: string = entry.detail;
  let where = project;
  if (phrase !== undefined) {
    bold = ctx.agentName(entry.threadId) ?? "The agent";
    what = phrase;
    where = `${project} › ${entry.title}`;
  } else if (kind === "running") {
    what = runningWord(entry.detail);
  } else if (kind === "followUps") {
    // "Waiting on “Fix the upload test” — when its checks pass" (the engine's words).
    what = entry.detail;
  } else if (kind === "needs") {
    where = `${project} › ${entry.title}`;
    bold = entry.detail;
    what = "";
  }
  const waiting = waitingLine(entry);
  if (waiting) where = `${where} · ${waiting}`;
  if (entry.kind === "childResultsHeld" && on && ctx.held.error) where = ctx.held.error;
  const card = on && request && phrase !== undefined;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox's keys (J/K, Enter) drive the selection
    <div
      id={`inbox-row-${entry.id}`}
      role="option"
      aria-selected={on}
      tabIndex={on ? 0 : -1}
      className={`${styles.row} ${card ? styles.req : ""}`}
      data-leaving={leaving ? "" : undefined}
      data-flip={`inbox-${entry.id}`}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        ctx.select(entry.id);
      }}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        ctx.open(entry);
      }}
    >
      <StateGlyph kind={GLYPH[kind]} label="" />
      <div className={styles.main}>
        <div className={styles.line}>
          <span className={styles.ell}>
            <b>{bold}</b>
            {what && <span className={styles.what}> {what}</span>}
          </span>
          <span className={styles.age}>{age(entry.since, ctx.now)}</span>
        </div>
        <div className={styles.where}>{where}</div>
        {card && (
          <RequestBody
            request={request}
            live={ctx.live(entry)}
            bindKeys={ctx.bindKeys}
            openThread={() => ctx.open(entry)}
          />
        )}
      </div>
      {!card && !leaving && <RowActions kind={kind} entry={entry} ctx={ctx} />}
    </div>
  );
}

/** Failed and review rows float their actions over the age (screens.md › Inbox). */
function RowActions({
  kind,
  entry,
  ctx,
}: {
  kind: SectionKind;
  entry: DeskEntry;
  ctx: RowContext;
}) {
  const threadId = entry.threadId;
  if (entry.kind === "childResultsHeld" && threadId) {
    const off = !ctx.held.ready(threadId);
    return (
      <div className={styles.acts}>
        <Button size="sm" tabIndex={-1} disabled={off} onClick={() => ctx.held.dismiss(threadId)}>
          Dismiss
        </Button>
        <Button
          size="sm"
          variant="key"
          tabIndex={-1}
          disabled={off}
          onClick={() => ctx.held.deliver(threadId)}
        >
          Deliver
        </Button>
      </div>
    );
  }
  const label =
    kind === "failed" || kind === "review"
      ? entry.refs.receiptId
        ? "Open receipt"
        : "Open thread"
      : kind === "needs"
        ? null
        : "Open thread";
  if (!label) return null;
  return (
    <div className={styles.acts}>
      <Button size="sm" tabIndex={-1} onClick={() => ctx.open(entry)}>
        {label}
      </Button>
    </div>
  );
}

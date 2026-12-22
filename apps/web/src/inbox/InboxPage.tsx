import { topicKey } from "@mythra/client";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useProjects, useSelector } from "../data/hooks.ts";
import { DiskLine } from "../disk/DiskLine.tsx";
import { useMinute } from "../frame/clock.ts";
import { landRunning } from "../receipt/land.ts";
import { Button, Kbd } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { type CurrentInbox, offerInbox } from "./current.ts";
import { useAgentNames, useHeldActions, useThreadTopics } from "./data.ts";
import flow from "./Flow.module.css";
import { useHeldMessage } from "./HeldBody.tsx";
import styles from "./Inbox.module.css";
import { Fold, type RowContext, Section } from "./InboxList.tsx";
import { KeysDialog } from "./KeysDialog.tsx";
import { HELP_KEY, ROW_KEYS } from "./keys.ts";
import { LandHost } from "./LandHost.tsx";
import { isHold } from "./model.ts";
import { type InboxRow, SECTIONS, type SectionKind, type Sections } from "./order.ts";
import type { CardKeys } from "./RequestCard.tsx";
import { PAGE_ROWS, stopsOf } from "./stops.ts";
import { useRowActions } from "./useActions.ts";
import { useDoubleClick } from "./useDoubleClick.ts";
import { useInboxKeys } from "./useInboxKeys.ts";
import { useInboxRows } from "./useRows.ts";
import { useOpenFolds, useSelection } from "./view.ts";

const TITLES: Record<SectionKind, string> = {
  pinned: "Pinned",
  needs: "Needs you",
  failed: "Failed checks",
  review: "Ready to review",
  land: "Ready to land",
  running: "Running",
  followUps: "Follow-ups waiting",
  idle: "Idle",
};
const WAITING = ["needs", "failed", "review", "land"] as const;
const FOLDS = ["running", "followUps", "idle"] as const;

/**
 * Every task across projects (screens.md › Inbox, product.md §2.8): what needs you, what failed, what
 * is ready to review and to land, then what runs, waits and idles. The whole page works from the
 * keyboard (keys.ts); the selected request opens in place as its card. Opening never accepts
 * anything, and landing always asks how first.
 */
export function InboxPage() {
  const rows = useInboxRows();
  const { base, shown } = rows;
  const { projects } = useProjects();
  const navigate = useNavigate();
  const now = useMinute();
  const page = useRef<HTMLDivElement>(null);
  const folds = useOpenFolds();
  const stops = useMemo(() => stopsOf(shown, folds.open, folds.limit), [shown, folds]);
  const selected = useSelection(stops, rows.settled);
  const row = stops.find((s) => s.id === selected.id)?.row;
  const { act, off, note, reset, landing, closeLanding } = useRowActions(page, rows, selected.id);
  const [help, setHelp] = useState(false);

  const { followed, named } = useFollowed(base, shown);
  useThreadTopics(followed);
  const held = useHeldActions();
  const message = useHeldMessage();
  const names = useAgentNames(named);
  const requests = useSelector((s) => s.entities.request);
  const topics = useSelector((s) => s.topics);
  const cardKeys = useRef<CardKeys | null>(null);
  const bindKeys = useCallback((k: CardKeys | null) => {
    cardKeys.current = k;
  }, []);
  const heldId = row?.entry?.kind === "childResultsHeld" ? row.threadId : undefined;
  const card = () => cardKeys.current ?? (heldId ? held.keys(heldId) : null);

  const ctx: RowContext = {
    selected: selected.id,
    now,
    projectName: (id) => projects.get(id)?.name ?? "",
    agentName: (id) => (id ? names.get(id) : undefined),
    request: (e) => (e.refs.requestId ? requests.get(e.refs.requestId) : undefined),
    message,
    live: (e) =>
      e.threadId
        ? topics.get(topicKey({ topic: "thread", threadId: e.threadId }))?.phase === "live"
        : false,
    select: selected.set,
    act,
    off,
    isPinned: rows.isPinned,
    note,
    bindKeys,
    seen: selected.seen,
    held,
    onPage: rows.onPage,
  };

  useInboxKeys(page, {
    stops,
    selected: selected.id,
    move: selected.move,
    fold: folds.set,
    isOpen: (kind) => folds.open.has(kind),
    more: folds.more,
    act: (action) => row && act(row, action),
    card,
    seen: selected.seen,
    help: () => setHelp(true),
  });
  useDoubleClick((id) => {
    const on = stops.find((s) => s.id === id)?.row;
    if (on) act(on, "open");
  });
  useOffered({
    row,
    pinned: row !== undefined && rows.isPinned(row),
    card,
    off,
    act,
    showKeys: () => setHelp(true),
  });

  const waiting = WAITING.reduce((n, k) => n + base[k].length, 0);

  return (
    <div className={styles.scroll}>
      <div ref={page} className={styles.page} data-flip="page" data-flip-x="center">
        <Head reset={reset} showKeys={() => setHelp(true)} />
        <Section kind="pinned" title={TITLES.pinned} rows={shown.pinned} ctx={ctx} />
        {rows.loading && waiting === 0 ? (
          <div
            className={styles.skeleton}
            role="status"
            aria-busy="true"
            aria-label="Loading the Inbox"
          />
        ) : waiting === 0 ? (
          <Calm running={base.running} start={() => void navigate({ to: "/new" })} />
        ) : (
          WAITING.map((k) => (
            <Section key={k} kind={k} title={TITLES[k]} rows={shown[k]} ctx={ctx} />
          ))
        )}
        <div className={flow.folds}>
          {FOLDS.map((k) => (
            <Fold
              key={k}
              kind={k}
              title={TITLES[k]}
              rows={shown[k]}
              max={folds.limit.get(k) ?? PAGE_ROWS}
              open={folds.open.has(k)}
              toggle={() => folds.set(k, !folds.open.has(k))}
              more={() => folds.more(k)}
              ctx={ctx}
            />
          ))}
        </div>
        {rows.problems.map((p) => (
          <p key={p} className={styles.error} role="alert">
            {p}
          </p>
        ))}
        <DiskLine />
        <Hints />
        <KeysDialog open={help} onClose={() => setHelp(false)} />
        {landing?.row.thread && (
          <LandHost
            key={landing.row.thread.id}
            thread={landing.row.thread}
            open={landing.open}
            onClose={closeLanding}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The threads the page keeps open: a request and a held message need their thread to be answered,
 * held results the revision they're delivered at, and a Land that runs is followed until it's done.
 * And the rows that name their agent: what asks, and a task's attempts.
 */
function useFollowed(base: ReturnType<typeof useInboxRows>["base"], shown: Sections) {
  const followed = useMemo(() => {
    const threads = (rows: readonly InboxRow[], which: (r: InboxRow) => boolean) =>
      rows.flatMap((r) => (r.threadId && which(r) ? [r.threadId] : []));
    return [
      ...threads(base.needs, asks),
      ...threads(
        base.needs,
        (r) => !!r.entry && (r.entry.kind === "childResultsHeld" || isHold(r.entry)),
      ),
      ...threads(base.land, (r) => landRunning(r.thread?.land)),
    ];
  }, [base.needs, base.land]);
  const named = useMemo(
    () => [
      ...base.needs.filter(asks),
      ...SECTIONS.flatMap((k) => shown[k].flatMap((r) => r.attempts ?? [])),
    ],
    [base.needs, shown],
  );
  return { followed, named };
}

const asks = (r: InboxRow) => r.entry?.refs.requestId !== undefined;

/** Ctrl+K reads the selected row from here while the page is open (current.ts). */
function useOffered(inbox: CurrentInbox) {
  const now = useRef(inbox);
  now.current = inbox;
  useEffect(() => {
    offerInbox(() => now.current);
    return () => offerInbox(null);
  }, []);
}

/** The title, how the list is ordered, and the way back when the user changed that. */
function Head({ reset, showKeys }: { reset: (() => void) | undefined; showKeys: () => void }) {
  return (
    <header className={flow.head}>
      <div>
        <h1 className={styles.title}>Inbox</h1>
        <p className={styles.sub}>
          From every project: what needs you, then failed checks, then work to review and to land,
          the oldest first. Pin what you want on top.{" "}
          {reset && (
            <button type="button" className={flow.reset} onClick={reset}>
              Back to the default order
            </button>
          )}
        </p>
      </div>
      <Button
        variant="ghost"
        icon="keyboard"
        className={flow.shortcuts}
        tip="Inbox shortcuts"
        kbd={HELP_KEY}
        onClick={showKeys}
      >
        Shortcuts
      </Button>
    </header>
  );
}

/** Nothing waiting: calm, centred, one way forward. */
function Calm({ running, start }: { running: readonly InboxRow[]; start: () => void }) {
  const working = new Set(running.map((r) => r.threadId ?? r.id)).size;
  return (
    <div className={styles.calm}>
      <Icon name="inbox" size={32} />
      <h2 className={styles.calmTitle}>Nothing is waiting on you</h2>
      <p>
        {working === 0
          ? "No threads are working."
          : `${working === 1 ? "One thread is" : `${working} threads are`} working.`}{" "}
        When one asks you something, finishes, or fails a check, it lands here.
      </p>
      <Button icon="compose" onClick={start}>
        New thread
      </Button>
    </div>
  );
}

/** The keys used most, at the end of the list; the rest are under Shortcuts. */
function Hints() {
  const hint = (does: string, ...keys: string[]) => (
    <span>
      {keys.map((k) => (
        <Kbd key={k} keys={k} />
      ))}{" "}
      {does}
    </span>
  );
  return (
    <div className={styles.keys} aria-hidden="true">
      {hint("move", "J", "K")}
      {hint("open", ROW_KEYS.open)}
      {hint("allow", "Ctrl+Enter")}
      {hint("deny", "Ctrl+Backspace")}
      {hint("land", ROW_KEYS.land)}
      {hint("archive", ROW_KEYS.archive)}
      {hint("pin", ROW_KEYS.pin)}
      {hint("all shortcuts", HELP_KEY)}
    </div>
  );
}

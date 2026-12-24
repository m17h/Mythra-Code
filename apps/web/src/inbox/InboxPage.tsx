import { topicKey } from "@mythra/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInbox } from "../data/frame.ts";
import { useProjects, useSelector } from "../data/hooks.ts";
import { DiskLine } from "../disk/DiskLine.tsx";
import { useMinute } from "../frame/clock.ts";
import { NewThreadMenu } from "../frame/NewThreadMenu.tsx";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { type CurrentInbox, offerInbox } from "./current.ts";
import { useHeldActions, useThreadTopics } from "./data.ts";
import flow from "./Flow.module.css";
import { useInboxGlide } from "./glide.ts";
import { useHeldMessage } from "./HeldBody.tsx";
import styles from "./Inbox.module.css";
import { type RowContext, Section, Working } from "./InboxList.tsx";
import { KeysDialog } from "./KeysDialog.tsx";
import { HELP_KEY } from "./keys.ts";
import { type DeskEntry, isHold, stopsOf } from "./model.ts";
import type { CardKeys } from "./RequestCard.tsx";
import { useRowActions } from "./useActions.ts";
import { useDoubleClick } from "./useDoubleClick.ts";
import { useInboxKeys } from "./useInboxKeys.ts";
import { useSelection, useWorkingOpen } from "./view.ts";

/**
 * What waits on the user, across projects (screens.md › Inbox, product.md §2.8): threads that need
 * them, then those that finished and they haven't seen, and folded under those what works. The engine
 * says what's here and what was seen; the page only shows it. It works from the keyboard (keys.ts),
 * and a request or a hold is answered in place. Opening never accepts anything.
 */
export function InboxPage() {
  const { needs, finished, working, status } = useInbox();
  const loading = status?.phase !== "live" && status?.phase !== "stale";
  const { projects } = useProjects();
  const now = useMinute();
  const page = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useWorkingOpen();
  const stops = useMemo(
    () => stopsOf({ needs, finished, working }, open),
    [needs, finished, working, open],
  );
  const selected = useSelection(stops, !loading);
  const row = stops.find((s) => s.id === selected.id)?.entry;
  const { act, off, note } = useRowActions(list, selected.id);
  const [help, setHelp] = useState(false);
  useInboxGlide(list, ghosts, !loading, open);

  useThreadTopics(useMemo(() => followed(needs, row), [needs, row]));
  const held = useHeldActions();
  const message = useHeldMessage();
  const requests = useSelector((s) => s.entities.request);
  const topics = useSelector((s) => s.topics);
  const cardKeys = useRef<CardKeys | null>(null);
  const bindKeys = useCallback((k: CardKeys | null) => {
    cardKeys.current = k;
  }, []);
  const heldId = row?.kind === "childResultsHeld" ? row.threadId : undefined;
  const card = () => cardKeys.current ?? (heldId ? held.keys(heldId) : null);

  const ctx: RowContext = {
    selected: selected.id,
    now,
    projectName: (id) => projects.get(id)?.name ?? "",
    request: (e) => (e.refs.requestId ? requests.get(e.refs.requestId) : undefined),
    message,
    live: (e) =>
      e.threadId
        ? topics.get(topicKey({ topic: "thread", threadId: e.threadId }))?.phase === "live"
        : false,
    select: selected.set,
    act,
    off,
    note,
    bindKeys,
    seen: selected.seen,
    held,
  };

  useInboxKeys(page, {
    stops,
    selected: selected.id,
    move: selected.move,
    open,
    fold: setOpen,
    act: (action) => row && act(row, action),
    card,
    seen: selected.seen,
    help: () => setHelp(true),
  });
  useDoubleClick((id) => {
    const on = stops.find((s) => s.id === id)?.entry;
    if (on) act(on, "open");
  });
  useOffered({ row, card, off, act, showKeys: () => setHelp(true) });

  const waits = needs.length + finished.length > 0;
  return (
    <div className={styles.scroll}>
      <div ref={page} className={styles.page} data-flip="page" data-flip-x="center">
        <Head showKeys={() => setHelp(true)} />
        <div ref={list} className={flow.glide}>
          <div ref={ghosts} className={flow.ghosts} aria-hidden="true" inert />
          <Section kind="needs" title="Needs you" rows={needs} ctx={ctx} />
          <Section kind="finished" title="Finished" rows={finished} ctx={ctx} />
          {!waits && (loading ? <Loading /> : <Calm working={working.length} />)}
          <Working rows={working} open={open} toggle={() => setOpen(!open)} ctx={ctx} />
          {status?.reason && (
            <p className={styles.error} role="alert">
              {status.reason}
            </p>
          )}
          <div data-glide-row="foot">
            <DiskLine />
          </div>
        </div>
        <KeysDialog open={help} onClose={() => setHelp(false)} />
      </div>
    </div>
  );
}

/**
 * The threads the page keeps open: a request and a held message need their thread to be answered, held
 * results the revision they're delivered at, and the selected one is archived at its own.
 */
function followed(needs: readonly DeskEntry[], selected: DeskEntry | undefined): string[] {
  const answered = (e: DeskEntry) =>
    e.refs.requestId !== undefined || e.kind === "childResultsHeld" || isHold(e);
  const rows = needs.filter(answered);
  if (selected && selected.kind !== "running") rows.push(selected);
  return rows.flatMap((e) => (e.threadId ? [e.threadId] : []));
}

/** Ctrl+K reads the selected row from here while the page is open (current.ts). */
function useOffered(inbox: CurrentInbox) {
  const now = useRef(inbox);
  now.current = inbox;
  useEffect(() => {
    offerInbox(() => now.current);
    return () => offerInbox(null);
  }, []);
}

const Head = ({ showKeys }: { showKeys: () => void }) => (
  <header className={flow.head}>
    <h1 className={styles.title}>Inbox</h1>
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

const Loading = () => (
  <div className={styles.skeleton} role="status" aria-busy="true" aria-label="Loading the Inbox" />
);

/** Nothing waiting: calm, centred, one way forward. */
function Calm({ working }: { working: number }) {
  const at = working === 1 ? "One thread is working." : `${working} threads are working.`;
  return (
    <div className={styles.calm}>
      <Icon name="inbox" size={32} />
      <h2 className={styles.calmTitle}>Nothing is waiting for you</h2>
      <p>
        {working === 0 ? "No threads are working." : at} When one asks you something, finishes or
        fails, it shows up here.
      </p>
      <NewThreadMenu
        trigger={(p) => (
          <Button icon="compose" {...p}>
            New thread
          </Button>
        )}
      />
    </div>
  );
}

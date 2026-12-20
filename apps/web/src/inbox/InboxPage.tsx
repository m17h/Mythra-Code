import { topicKey } from "@mythra/client";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDesk, useProjects, useSelector } from "../data/hooks.ts";
import { useMinute } from "../frame/clock.ts";
import { receiptPath } from "../receipt/path.ts";
import { threadPath } from "../routes/nav.ts";
import { Button, Kbd } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { matches, typingTarget } from "../ui/keys.ts";
import { useAgentNames, useHeldActions, useThreadTopics } from "./data.ts";
import styles from "./Inbox.module.css";
import { type RowContext, Section } from "./InboxList.tsx";
import {
  type DeskEntry,
  inboxSections,
  nextSelection,
  primarySurface,
  runningThreads,
  step,
} from "./model.ts";
import type { CardKeys } from "./RequestCard.tsx";

/**
 * Remembered across visits, so coming back from a Receipt you just kept lands on the entry after it
 * (answering or acting advances), and the Running and Follow-ups folds stay as you left them.
 */
const memory = {
  ids: [] as readonly string[],
  selected: null as string | null,
  open: { running: false, followUps: false },
};

/**
 * Everything waiting on you, across projects (screens.md › Inbox, product.md §2.8). J/K or ↓/↑ move
 * the selection at once; the selected request opens in place as its card; Enter opens the entry's
 * primary surface (its Receipt, else its thread). Opening never accepts anything.
 */
export function InboxPage() {
  const { entries, status } = useDesk();
  const { projects } = useProjects();
  const navigate = useNavigate();
  const now = useMinute();
  const { settings } = useSearch({ strict: false }) as { settings?: string };
  const sections = useMemo(() => inboxSections(entries), [entries]);
  const [open, setOpen] = useState(memory.open);
  memory.open = open;

  const visible = useMemo(
    () => [
      ...sections.needs,
      ...sections.failed,
      ...sections.review,
      ...(open.running ? sections.running : []),
      ...(open.followUps ? sections.followUps : []),
    ],
    [sections, open],
  );
  const selected = useSelection(visible.map((e) => e.id));

  const needsThreads = useMemo(
    () => sections.needs.flatMap((e) => (e.threadId && e.refs.requestId ? [e.threadId] : [])),
    [sections.needs],
  );
  // Held results are delivered at the thread's revision, so their threads are open too.
  const heldThreads = useMemo(
    () =>
      sections.needs.flatMap((e) =>
        e.threadId && e.kind === "childResultsHeld" ? [e.threadId] : [],
      ),
    [sections.needs],
  );
  useThreadTopics([...needsThreads, ...heldThreads]);
  const held = useHeldActions();
  const names = useAgentNames(needsThreads);
  const requests = useSelector((s) => s.entities.request);
  const topics = useSelector((s) => s.topics);

  const cardKeys = useRef<CardKeys | null>(null);
  const bindKeys = useCallback((k: CardKeys | null) => {
    cardKeys.current = k;
  }, []);

  const openEntry = useCallback(
    (e: DeskEntry) => {
      const to = primarySurface(e);
      if (to.kind === "receipt") void navigate(receiptPath(to.projectId, to.threadId, "inbox"));
      else if (to.kind === "thread") void navigate(threadPath(to.projectId, to.threadId));
    },
    [navigate],
  );

  const ctx: RowContext = {
    selected: selected.id,
    now,
    projectName: (id) => projects.get(id)?.name ?? "",
    agentName: (id) => (id ? names.get(id) : undefined),
    request: (e) => (e.refs.requestId ? requests.get(e.refs.requestId) : undefined),
    live: (e) =>
      e.threadId
        ? topics.get(topicKey({ topic: "thread", threadId: e.threadId }))?.phase === "live"
        : false,
    select: selected.set,
    open: openEntry,
    bindKeys,
    held,
  };

  const movedByKey = useRef(false);
  // The page's keys, while no layer, menu or dialog is over it.
  const live = useRef({ visible, selected, openEntry, settings });
  live.current = { visible, selected, openEntry, settings };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const { visible, selected, openEntry, settings } = live.current;
      const target = e.target as HTMLElement | null;
      if (settings || target?.closest('[role="dialog"], [role="menu"], [role="alertdialog"]'))
        return;
      const ids = visible.map((v) => v.id);
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
      const move = (by: 1 | -1) => {
        e.preventDefault();
        movedByKey.current = true;
        selected.set(step(ids, selected.id, by));
      };
      // A held key never answers two requests: the next one has to be read first.
      if (matches(e, "Ctrl+Enter")) {
        if (!e.repeat && cardKeys.current?.allow) {
          e.preventDefault();
          cardKeys.current.allow();
        }
        return;
      }
      if (matches(e, "Ctrl+Backspace")) {
        if (!typingTarget(target) && !e.repeat && cardKeys.current?.deny) {
          e.preventDefault();
          cardKeys.current.deny();
        }
        return;
      }
      if (typingTarget(target) || !plain) return;
      if (e.key === "j" || e.key === "ArrowDown") return move(1);
      if (e.key === "k" || e.key === "ArrowUp") return move(-1);
      if (e.key === "Enter" && !target?.closest("button, a, input, textarea, select")) {
        const entry = visible.find((v) => v.id === selected.id);
        if (entry) {
          e.preventDefault();
          openEntry(entry);
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Keep the selection on screen as it moves. Focus goes with it when the keys moved it or focus
  // was already in the list: the selected row is the list's one Tab stop.
  useEffect(() => {
    if (!selected.id) return;
    const row = document.getElementById(`inbox-row-${selected.id}`);
    row?.scrollIntoView({ block: "nearest", behavior: "auto" });
    const byKey = movedByKey.current;
    movedByKey.current = false;
    if (byKey || document.activeElement?.closest('[role="listbox"]')) {
      row?.focus({ preventScroll: true });
    }
  }, [selected.id]);

  const waiting = sections.needs.length + sections.failed.length + sections.review.length;
  const loading = status?.phase !== "live" && status?.phase !== "stale";
  const running = runningThreads(sections);

  return (
    <div className={styles.scroll}>
      <div className={styles.page} data-flip="page" data-flip-x="center">
        <h1 className={styles.title}>Inbox</h1>
        <p className={styles.sub}>
          What's waiting on you, from every project: questions and approvals, failed checks, and
          work that's ready to review.
        </p>
        {loading && entries.length === 0 ? (
          <div
            className={styles.skeleton}
            role="status"
            aria-busy="true"
            aria-label="Loading the Inbox"
          />
        ) : waiting === 0 ? (
          <div className={styles.calm}>
            <Icon name="inbox" size={32} />
            <h2 className={styles.calmTitle}>Nothing is waiting on you</h2>
            <p>
              {running === 0
                ? "No threads are working."
                : `${running === 1 ? "One thread is" : `${running} threads are`} working.`}{" "}
              When one asks you something, finishes, or fails a check, it lands here.
            </p>
            <Button icon="compose" onClick={() => void navigate({ to: "/new" })}>
              New thread
            </Button>
          </div>
        ) : (
          <>
            <Section kind="needs" title="Needs you" entries={sections.needs} ctx={ctx} />
            <Section kind="failed" title="Failed checks" entries={sections.failed} ctx={ctx} />
            <Section kind="review" title="Ready to review" entries={sections.review} ctx={ctx} />
          </>
        )}
        <Folds sections={sections} open={open} setOpen={setOpen} ctx={ctx} />
        {status?.reason && <p className={styles.error}>{status.reason}</p>}
        <div className={styles.keys} aria-hidden="true">
          <span>
            <Kbd keys="J" />
            <Kbd keys="K" /> move
          </span>
          <span>
            <Kbd keys="Enter" /> open
          </span>
          <span>
            <Kbd keys="Ctrl+Enter" /> allow
          </span>
          <span>
            <Kbd keys="Ctrl+Backspace" /> deny
          </span>
        </div>
      </div>
    </div>
  );
}

/** Running and waiting follow-ups: folded by default, one click (and J/K) away. */
function Folds({
  sections,
  open,
  setOpen,
  ctx,
}: {
  sections: ReturnType<typeof inboxSections>;
  open: typeof memory.open;
  setOpen: (o: typeof memory.open) => void;
  ctx: RowContext;
}) {
  const running = sections.running.length;
  const follow = sections.followUps.length;
  if (running === 0 && follow === 0) return null;
  return (
    <>
      <div className={styles.toggles}>
        {running > 0 && (
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={open.running}
            onClick={() => setOpen({ ...open, running: !open.running })}
          >
            <Icon name="chevron-right" size={12} />
            Running<span className={styles.count}>{running}</span>
          </button>
        )}
        {follow > 0 && (
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={open.followUps}
            onClick={() => setOpen({ ...open, followUps: !open.followUps })}
          >
            <Icon name="chevron-right" size={12} />
            Follow-ups waiting<span className={styles.count}>{follow}</span>
          </button>
        )}
      </div>
      {open.running && (
        <Section kind="running" title="Running" entries={sections.running} ctx={ctx} head={false} />
      )}
      {open.followUps && (
        <Section
          kind="followUps"
          title="Follow-ups waiting"
          entries={sections.followUps}
          ctx={ctx}
          head={false}
        />
      )}
    </>
  );
}

/**
 * The selected entry, kept across changes to the list: when it leaves, the selection moves to the
 * entry that followed it (nextSelection). Derived during render, so the moved selection and the
 * shorter list draw in the same frame.
 */
function useSelection(ids: readonly string[]) {
  const key = ids.join("\n");
  const [state, setState] = useState(() => ({
    key,
    ids,
    id: nextSelection(memory.ids, memory.selected, ids),
  }));
  let current = state;
  if (state.key !== key) {
    current = { key, ids, id: nextSelection(state.ids, state.id, ids) };
    setState(current);
  }
  memory.ids = current.ids;
  memory.selected = current.id;
  const set = useCallback(
    (id: string | null) => setState((s) => (s.id === id ? s : { ...s, id })),
    [],
  );
  return { id: current.id, set };
}

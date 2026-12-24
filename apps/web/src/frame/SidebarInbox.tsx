import { useParams } from "@tanstack/react-router";
import { type ReactNode, useMemo, useRef } from "react";
import { useProjects } from "../data/hooks.ts";
import { useThreadTopics } from "../inbox/data.ts";
import { useInboxGlide } from "../inbox/glide.ts";
import { type DeskEntry, isHold, isUnseen, rowWords, type ThreadRows } from "../inbox/model.ts";
import { ACTIONS } from "../inbox/RowMenu.tsx";
import { useRowActions } from "../inbox/useActions.ts";
import { IconButton } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { ListRow } from "../ui/ListRow.tsx";
import { Menu, MenuItem } from "../ui/Menu.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { useMinute } from "./clock.ts";
import { useCover } from "./cover.ts";
import { AgentRow, useRovingRows } from "./ProjectList.tsx";
import sidebar from "./Sidebar.module.css";
import styles from "./SidebarInbox.module.css";
import { useSidebarPref } from "./state.tsx";
import { age } from "./threads.ts";

/** The sidebar's rows aren't the Inbox page's, so opening one leaves nothing there to play. */
const NO_LIST = { current: null };

/**
 * The sidebar as the inbox (Settings › General; screens.md › The sidebar as your inbox): over the
 * projects, the threads that wait for the user, then a folded group of those at work. What's in
 * which is the Inbox's own (inbox/model.ts), so a thread comes and goes here as it does there. Its row
 * in its project, in `children`, is away meanwhile.
 */
export function SidebarInbox({
  rows: { waiting, working },
  ready,
  children,
}: {
  rows: ThreadRows;
  ready: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useSidebarPref("sidebarWorking");
  const params = useParams({ strict: false }) as { threadId?: string };
  const covered = useCover() !== undefined;
  const nav = useRef<HTMLElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);
  const onKey = useRovingRows(nav);
  useInboxGlide(box, ghosts, ready, open);
  // Only its thread says whose sub-agent a thread on hold is, and so where its row goes.
  useThreadTopics(
    useMemo(() => waiting.flatMap((e) => (isHold(e) && e.threadId ? [e.threadId] : [])), [waiting]),
  );
  // Folded, the group stands for the thread on screen inside it, as a project does.
  const inside = !open && !covered && working.some((e) => e.threadId === params.threadId);
  const some = waiting.length + working.length > 0;
  return (
    <div ref={box} className={styles.box}>
      <div ref={ghosts} className={styles.ghosts} aria-hidden="true" inert />
      {some && (
        <nav ref={nav} className={sidebar.section} aria-label="Your inbox" onKeyDown={onKey}>
          {waiting.length > 0 && (
            <div className={sidebar.label} data-glide-row="head:waiting">
              Waiting for you
            </div>
          )}
          {waiting.map((e) => (
            <InboxRow key={e.threadId} row={e} />
          ))}
          {working.length > 0 && (
            <div className={styles.fold} data-glide-row="head:working">
              <ListRow
                data-row=""
                tabIndex={-1}
                current={inside}
                aria-expanded={open}
                glyph={<Icon name="chevron-right" size={12} className={styles.chevron} />}
                title="Working"
                meta={working.length}
                onClick={() => setOpen(!open)}
              />
            </div>
          )}
          {open && working.map((e) => <InboxRow key={e.threadId} row={e} />)}
        </nav>
      )}
      <div className={some ? styles.rest : undefined} data-glide-row="rest">
        {children}
      </div>
    </div>
  );
}

/** A thread out of its project, so its second line says which, after why it's here. */
function InboxRow({ row }: { row: DeskEntry }) {
  const params = useParams({ strict: false }) as { threadId?: string; agentId?: string };
  const covered = useCover() !== undefined;
  const { projects } = useProjects();
  const now = useMinute();
  const { act, off, note } = useRowActions(NO_LIST, null);
  const here = params.threadId === row.threadId;
  const agentId = here ? params.agentId : undefined;
  const words = rowWords(row);
  const project = projects.get(row.projectId)?.name;
  return (
    <div data-glide-row={row.id}>
      <ListRow
        data-row=""
        tabIndex={here && !agentId ? 0 : -1}
        current={here && !agentId && !covered}
        className={styles.row}
        glyph={<StateGlyph kind={words.glyph} label="" />}
        title={
          <>
            <span className={styles.title} data-unseen={isUnseen(row) || undefined}>
              {row.title}
            </span>
            <span className={styles.why}>
              {note?.text ?? [words.reason, project].filter(Boolean).join(" · ")}
            </span>
          </>
        }
        meta={age(row.since, now)}
        data-tip={[row.title, words.detail].filter(Boolean).join(" · ")}
        onClick={() => act(row, "open")}
        actions={
          <Menu
            label={`More for ${row.title}`}
            trigger={(p) => (
              <IconButton
                {...p}
                data-row-action=""
                tabIndex={-1}
                size="sm"
                icon="more"
                label={`More for ${row.title}`}
                tip="More"
              />
            )}
          >
            <RowItems row={row} act={act} off={off} />
          </Menu>
        }
      />
      {agentId && <AgentRow agentId={agentId} covered={covered} />}
    </div>
  );
}

/** What ⋯ offers. Its thread is read while the menu is open: archiving goes by its revision. */
function RowItems({
  row,
  act,
  off,
}: { row: DeskEntry } & Pick<ReturnType<typeof useRowActions>, "act" | "off">) {
  useThreadTopics(row.threadId ? [row.threadId] : []);
  return (["receipt", "seen", "archive"] as const).map((action) => {
    const why = off(row, action);
    return (
      <MenuItem
        key={action}
        icon={ACTIONS[action].icon}
        disabled={why !== null}
        {...(why === null ? {} : { reason: why })}
        onSelect={() => act(row, action)}
      >
        {ACTIONS[action].label}
      </MenuItem>
    );
  });
}

import { type EntityOf, selectDesk, selectThread } from "@mythra/client";
import { attemptTitle, type ProjectId, type ThreadId } from "@mythra/protocol";
import { useLocation, useNavigate, useParams } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  memo,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAgentGlyph } from "../agents/data.ts";
import { Letter } from "../attempts/Letter.tsx";
import { chatsProject, userProjects } from "../data/chats.ts";
import { useCommand } from "../data/commands.ts";
import { useDeskByThread } from "../data/frame.ts";
import { useProjects, useSelector } from "../data/hooks.ts";
import { useThreads } from "../data/threads.ts";
import { planPath } from "../plan/nav.ts";
import { ProjectMenu } from "../project/ProjectMenu.tsx";
import { threadPath } from "../routes/nav.ts";
import { useCapability } from "../thread-about/data.ts";
import { IconButton } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { ListRow } from "../ui/ListRow.tsx";
import { Menu, MenuItem } from "../ui/Menu.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { useToast } from "../ui/Toast.tsx";
import { EditButton, PickRow } from "./cleanup/EditBar.tsx";
import { useGoing } from "./cleanup/removing.ts";
import { useCleanup } from "./cleanup/selection.tsx";
import { bumpThreads, useMinute, useProjectThreadsVersion } from "./clock.ts";
import { useCover } from "./cover.ts";
import { EMPTY_BLOCK, FIRST_BLOCK, glideBlock } from "./projectsGlide.tsx";
import styles from "./Sidebar.module.css";
import {
  age,
  deskMoved,
  initials,
  inPlace,
  NOWHERE,
  sidebarThreads,
  threadGlyph,
} from "./threads.ts";

type Project = EntityOf<"project">;
type Thread = EntityOf<"thread">;

/**
 * Projects and their threads, from the engine (projects topic, threads.list per project, the Desk
 * for glyphs). The engine's own chats project isn't one of them (ChatList shows its threads). One
 * Tab stop: ↑/↓ move between rows, Home/End jump, → reaches a row's actions. Edit (in the label)
 * turns the rows into checkboxes for bulk cleanup. Threads in `elsewhere` have their row in the
 * sidebar's inbox (SidebarInbox.tsx).
 */
export function ProjectList({ elsewhere = NOWHERE }: { elsewhere?: ReadonlySet<string> }) {
  const { projects, status } = useProjects();
  const desk = useDeskByThread();
  const list = useMemo(() => userProjects(projects), [projects]);
  const { shown } = useCleanup();
  const chats = chatsProject(projects);
  const canEdit =
    useCapability("cleanup") && (list.length > 0 || (chats ? shown(chats.id).length > 0 : false));

  // The Desk moves when a thread starts, finishes or needs you: re-read the lists of the projects
  // it moved in (coalesced). The first Desk counts as a move from an empty one.
  const entries = useSelector(selectDesk);
  const seen = useRef<typeof entries>([]);
  useEffect(() => {
    const t = window.setTimeout(() => {
      const moved = deskMoved(seen.current, entries);
      seen.current = entries;
      if (moved.size) bumpThreads(moved);
    }, 250);
    return () => window.clearTimeout(t);
  }, [entries]);

  const box = useRef<HTMLElement>(null);
  const onKey = useRovingRows(box);

  if (!list.length && status?.phase !== "live") {
    return (
      <nav className={styles.section} aria-busy="true" aria-label="Projects">
        <div className={styles.label}>Projects</div>
        <div className={styles.skeleton} />
        <div className={styles.skeleton} />
        <div className={styles.skeleton} />
      </nav>
    );
  }
  if (!list.length) {
    return (
      <nav className={styles.section} aria-label="Projects">
        <div className={styles.label} {...glideBlock(FIRST_BLOCK)}>
          <span>Projects</span>
          {canEdit && <EditButton />}
        </div>
        <div className={styles.empty} {...glideBlock(EMPTY_BLOCK)}>
          <p>No projects yet.</p>
          <p className={styles.emptyHint}>
            Use <b>Add project</b> above to add a folder you work in.
          </p>
        </div>
      </nav>
    );
  }
  return (
    <nav ref={box} className={styles.section} aria-label="Projects" onKeyDown={onKey}>
      <div className={styles.label} {...glideBlock(FIRST_BLOCK)}>
        <span>Projects</span>
        {canEdit && <EditButton />}
      </div>
      {list.map((p) => (
        <ProjectGroup key={p.id} project={p} desk={desk} elsewhere={elsewhere} />
      ))}
    </nav>
  );
}

/**
 * A list of rows that is one Tab stop: exactly one row takes Tab (the current thread, else the
 * first), and the returned handler moves between them.
 */
export function useRovingRows(box: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const rows = [...(box.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    if (rows.length && !rows.some((r) => r.tabIndex === 0) && rows[0]) rows[0].tabIndex = 0;
  });
  return (e: KeyboardEvent<HTMLElement>) => rove(box.current, e);
}

/** Roving focus over the rows: the list is one Tab stop. */
function rove(box: HTMLElement | null, e: KeyboardEvent) {
  if (!box) return;
  const rows = [...box.querySelectorAll<HTMLElement>("[data-row]")];
  const active = document.activeElement as HTMLElement | null;
  // On a row, or in one's actions: rows that share a parent are told apart by the first.
  const on = active ? rows.indexOf(active) : -1;
  const at = on < 0 ? rows.findIndex((r) => r.parentElement?.contains(active)) : on;
  let to = -1;
  if (e.key === "ArrowDown") to = Math.min(rows.length - 1, at + 1);
  else if (e.key === "ArrowUp") to = Math.max(0, at - 1);
  else if (e.key === "Home") to = 0;
  else if (e.key === "End") to = rows.length - 1;
  else if (e.key === "ArrowRight" && rows[at] === active) {
    rows[at]?.parentElement?.querySelector<HTMLElement>("[data-row-action]")?.focus();
  } else if (e.key === "ArrowLeft" && at >= 0 && rows[at] !== active) rows[at]?.focus();
  else return;
  e.preventDefault();
  if (to < 0) return;
  for (const r of rows) r.tabIndex = -1;
  const row = rows[to];
  if (row) {
    row.tabIndex = 0;
    row.focus();
  }
}

/** For a row that arrives while the list may be scrolled away from it. */
const bringIntoView = (row: HTMLElement | null) => row?.scrollIntoView({ block: "nearest" });

function ProjectGroup({
  project,
  desk,
  elsewhere,
}: {
  project: Project;
  desk: ReadonlyMap<string, EntityOf<"deskEntry">[]>;
  elsewhere: ReadonlySet<string>;
}) {
  const navigate = useNavigate();
  const params = useParams({ strict: false }) as {
    projectId?: string;
    threadId?: string;
    agentId?: string;
  };
  const cover = useCover();
  const onPlan = useLocation().pathname === `/projects/${project.id}/plan`;
  const { threads, error, refresh } = useThreads(project.id as ProjectId);
  const version = useProjectThreadsVersion(project.id);
  const now = useMinute();
  const [collapsed, setCollapsed] = useState(false);
  const listed = useMemo(() => sidebarThreads(threads), [threads]);
  // While the project is being removed its rows stay, to leave with it.
  const going = useGoing(project.id);
  const held = useRef(listed);
  if (!going) held.current = listed;
  const rows = held.current;
  const here = inPlace(rows, elsewhere);
  const cleanup = useCleanup();
  const { editing, show } = cleanup;
  useEffect(
    () =>
      show(
        project.id,
        rows.map((t) => t.id),
      ),
    [show, project.id, rows],
  );

  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    refresh();
  }, [version, refresh]);

  // Its own layer's row, and the one that stands for the thread on screen while its rows are folded.
  const current =
    cover === project.id ||
    (!cover && collapsed && !onPlan && here.some((t) => t.id === params.threadId));
  const needsInside = collapsed && here.some((t) => threadGlyph(t, desk.get(t.id)) === "needs");
  const tile = (
    <span className={styles.tile} aria-hidden="true">
      {initials(project.name)}
    </span>
  );
  if (editing) {
    const checked = cleanup.projectChecked(project.id);
    return (
      <div className={styles.project} {...glideBlock(project.id)}>
        <PickRow
          strong
          checked={checked}
          stale={project.state === "missing"}
          glyph={tile}
          title={project.name}
          meta={collapsed ? rows.length : undefined}
          onToggle={() => cleanup.setProject(project.id, checked !== true)}
        />
        {!collapsed &&
          rows.map((t) => (
            <PickRow
              key={t.id}
              checked={cleanup.threadChecked(t.id, project.id)}
              glyph={<RowMark thread={t} kind={threadGlyph(t, desk.get(t.id))} />}
              title={t.title}
              meta={age(t.updatedAt, now)}
              onToggle={() => cleanup.toggleThread(t.id, project.id)}
            />
          ))}
      </div>
    );
  }
  return (
    <div className={styles.project} {...glideBlock(project.id)}>
      <ListRow
        data-row=""
        tabIndex={-1}
        tone="strong"
        current={current}
        aria-expanded={!collapsed}
        stale={project.state === "missing"}
        glyph={tile}
        title={project.name}
        meta={
          collapsed ? (
            needsInside ? (
              <span className={styles.needsDot} role="img" aria-label="Needs you" />
            ) : (
              here.length
            )
          ) : undefined
        }
        onClick={() => setCollapsed((c) => !c)}
        actions={
          <>
            <ProjectMenu project={project} />
            <IconButton
              data-row-action=""
              tabIndex={-1}
              size="sm"
              icon="plus"
              label={`New thread in ${project.name}`}
              onClick={() => void navigate({ to: "/new", search: { project: project.id } })}
            />
          </>
        }
      />
      {/* Its plan has a row only while it's on screen, so the sidebar always says where you are. */}
      {onPlan && (
        <ListRow
          ref={bringIntoView}
          data-row=""
          tabIndex={0}
          current={!cover}
          glyph={<Icon name="board" size={16} />}
          title="Plan"
          onClick={() => void navigate(planPath(project.id))}
        />
      )}
      {!collapsed && error && <p className={styles.rowError}>Couldn't load threads · {error}</p>}
      {!collapsed &&
        here.map((t) => (
          <ThreadRow
            key={t.id}
            thread={t}
            glyph={threadGlyph(t, desk.get(t.id))}
            age={age(t.updatedAt, now)}
            current={params.threadId === t.id && !params.agentId}
            covered={params.threadId === t.id && cover !== undefined}
            agentId={params.threadId === t.id ? params.agentId : undefined}
          />
        ))}
    </div>
  );
}

/** A row's status, then its letter when it's another attempt at a task with the same title. */
function RowMark({ thread, kind }: { thread: Thread; kind: ReturnType<typeof threadGlyph> }) {
  return (
    <>
      <StateGlyph kind={kind} />
      <Letter thread={thread} />
    </>
  );
}

/** The sub-agent on screen, under its thread's row. */
export function AgentRow({ agentId, covered }: { agentId: string; covered: boolean }) {
  const title = useSelector((s) => selectThread(s, agentId)?.title);
  const glyph = useAgentGlyph(agentId);
  return (
    <ListRow
      data-row=""
      tabIndex={0}
      tone="child"
      current={!covered}
      glyph={<StateGlyph kind={glyph} size={12} />}
      aria-label={`Sub-agent: ${title ?? "agent"}`}
      title={title ?? "Sub-agent"}
      data-tip-overflow=""
    />
  );
}

/** Memoised: a sidebar holds hundreds, and a Desk change is about one or two. */
export const ThreadRow = memo(function ThreadRow({
  thread,
  glyph,
  age: shownAge,
  current,
  covered,
  agentId,
}: {
  thread: Thread;
  glyph: ReturnType<typeof threadGlyph>;
  age: string;
  current: boolean;
  /** On screen but under a layer, whose row is the current one (cover.ts). */
  covered: boolean;
  agentId: string | undefined;
}) {
  const navigate = useNavigate();
  const name = attemptTitle(thread);
  const archive = useCommand("thread.archive");
  const toast = useToast();
  const setArchived = async (archived: boolean) => {
    // The list's revision: only a thread that's open has one in the client.
    const at = archived ? { expectRev: thread.rev } : {};
    const done = await archive.run({ threadId: thread.id as ThreadId, archived }, at);
    if (!done) return;
    bumpThreads();
    if (!archived) return;
    if (current || agentId) void navigate({ to: "/new" });
    toast({
      text: `Archived “${name}”`,
      action: { label: "Undo", run: () => void setArchived(false) },
    });
  };
  return (
    <>
      <ListRow
        data-row=""
        tabIndex={current ? 0 : -1}
        current={current && !covered}
        className={agentId ? styles.parentRow : undefined}
        glyph={<RowMark thread={thread} kind={glyph} />}
        title={thread.title}
        meta={shownAge}
        data-tip-overflow=""
        onClick={() => void navigate(threadPath(thread.projectId, thread.id))}
        actions={
          <Menu
            label={`More for ${name}`}
            trigger={(p) => (
              <IconButton
                {...p}
                data-row-action=""
                tabIndex={-1}
                size="sm"
                icon="more"
                label={`More for ${name}`}
                tip="More"
              />
            )}
          >
            <MenuItem
              icon="archive"
              disabled={archive.disabled}
              onSelect={() => void setArchived(true)}
            >
              Archive
            </MenuItem>
          </Menu>
        }
      />
      {agentId && <AgentRow agentId={agentId} covered={covered} />}
    </>
  );
});

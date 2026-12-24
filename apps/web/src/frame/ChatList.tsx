import type { EntityOf } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useMemo, useRef } from "react";
import { chatsProject } from "../data/chats.ts";
import { useDeskByThread } from "../data/frame.ts";
import { useProjects } from "../data/hooks.ts";
import { useThreads } from "../data/threads.ts";
import { useCapability } from "../thread-about/data.ts";
import { IconButton } from "../ui/Button.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { PickAll, PickRow } from "./cleanup/EditBar.tsx";
import { groupChecked, useCleanup } from "./cleanup/selection.tsx";
import { useMinute, useProjectThreadsVersion } from "./clock.ts";
import { useCover } from "./cover.ts";
import { ThreadRow, useRovingRows } from "./ProjectList.tsx";
import { glideBlock, LAST_BLOCK } from "./projectsGlide.tsx";
import styles from "./Sidebar.module.css";
import { age, inPlace, NOWHERE, sidebarThreads, threadGlyph } from "./threads.ts";

type Desk = ReadonlyMap<string, EntityOf<"deskEntry">[]>;

/**
 * Chats (decisions/0010): threads with no project, below the projects. Their rows are thread rows;
 * + starts a new chat. The engine makes its chats project with the first chat, so until then the
 * section holds only its hint. One Tab stop, like the projects. In edit mode the label selects
 * every chat, and the rows are checkboxes; the chats project itself always stays.
 */
export function ChatList({ elsewhere = NOWHERE }: { elsewhere?: ReadonlySet<string> }) {
  const { projects } = useProjects();
  const desk = useDeskByThread();
  const navigate = useNavigate();
  const on = useCapability("chats");
  const space = chatsProject(projects);
  const cleanup = useCleanup();
  const box = useRef<HTMLElement>(null);
  const onKey = useRovingRows(box);
  if (!on) return null;
  const ids = space ? cleanup.shown(space.id) : [];
  const all = groupChecked(ids, (id) => cleanup.picked.threads.has(id));
  return (
    <nav
      ref={box}
      className={styles.section}
      aria-label="Chats"
      onKeyDown={onKey}
      {...glideBlock(LAST_BLOCK)}
    >
      <div className={styles.label}>
        {cleanup.editing && ids.length > 0 ? (
          <PickAll
            quiet
            checked={all}
            label="Chats"
            onToggle={() => cleanup.setThreads(ids, all !== true)}
          />
        ) : (
          <span>Chats</span>
        )}
        {!cleanup.editing && (
          <IconButton
            className={styles.labelAction}
            size="sm"
            icon="plus"
            label="New chat"
            onClick={() => void navigate({ to: "/new", search: { chat: true } })}
          />
        )}
      </div>
      {space ? <ChatRows space={space} desk={desk} elsewhere={elsewhere} /> : <Hint />}
    </nav>
  );
}

function Hint() {
  return <p className={styles.chatsHint}>For questions that don't need a project.</p>;
}

function ChatRows({
  space,
  desk,
  elsewhere,
}: {
  space: EntityOf<"project">;
  desk: Desk;
  elsewhere: ReadonlySet<string>;
}) {
  const params = useParams({ strict: false }) as { threadId?: string; agentId?: string };
  const covered = useCover() !== undefined;
  const { threads, error, refresh } = useThreads(space.id as ProjectId);
  const version = useProjectThreadsVersion(space.id);
  const now = useMinute();
  const rows = useMemo(() => sidebarThreads(threads), [threads]);
  const cleanup = useCleanup();
  const { show } = cleanup;
  useEffect(
    () =>
      show(
        space.id,
        rows.map((t) => t.id),
      ),
    [show, space.id, rows],
  );

  // ProjectList re-reads the lists when the Desk moves (bumpThreads); follow the same version.
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    refresh();
  }, [version, refresh]);

  if (error) return <p className={styles.rowError}>Couldn't load chats · {error}</p>;
  if (!rows.length) return <Hint />;
  if (cleanup.editing) {
    return (
      <>
        {rows.map((t) => (
          <PickRow
            key={t.id}
            checked={cleanup.threadChecked(t.id, space.id)}
            glyph={<StateGlyph kind={threadGlyph(t, desk.get(t.id))} />}
            title={t.title}
            meta={age(t.updatedAt, now)}
            onToggle={() => cleanup.toggleThread(t.id, space.id)}
          />
        ))}
      </>
    );
  }
  return (
    <>
      {inPlace(rows, elsewhere).map((t) => (
        <ThreadRow
          key={t.id}
          thread={t}
          glyph={threadGlyph(t, desk.get(t.id))}
          age={age(t.updatedAt, now)}
          current={params.threadId === t.id && !params.agentId}
          covered={params.threadId === t.id && covered}
          agentId={params.threadId === t.id ? params.agentId : undefined}
        />
      ))}
    </>
  );
}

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
import { useMinute, useThreadsVersion } from "./clock.ts";
import { ThreadRow, useRovingRows } from "./ProjectList.tsx";
import styles from "./Sidebar.module.css";
import { age, sidebarThreads, threadGlyph } from "./threads.ts";

type Desk = ReadonlyMap<string, EntityOf<"deskEntry">[]>;

/**
 * Chats (decisions/0010): threads with no project, below the projects. Their rows are thread rows;
 * + starts a new chat. The engine makes its chats project with the first chat, so until then the
 * section holds only its hint. One Tab stop, like the projects.
 */
export function ChatList() {
  const { projects } = useProjects();
  const desk = useDeskByThread();
  const navigate = useNavigate();
  const on = useCapability("chats");
  const space = chatsProject(projects);
  const box = useRef<HTMLElement>(null);
  const onKey = useRovingRows(box);
  if (!on) return null;
  return (
    <nav ref={box} className={styles.section} aria-label="Chats" onKeyDown={onKey}>
      <div className={styles.label}>
        <span>Chats</span>
        <IconButton
          className={styles.labelAction}
          size="sm"
          icon="plus"
          label="New chat"
          onClick={() => void navigate({ to: "/new", search: { chat: true } })}
        />
      </div>
      {space ? <ChatRows space={space} desk={desk} /> : <Hint />}
    </nav>
  );
}

function Hint() {
  return <p className={styles.chatsHint}>For questions that don't need a project.</p>;
}

function ChatRows({ space, desk }: { space: EntityOf<"project">; desk: Desk }) {
  const params = useParams({ strict: false }) as { threadId?: string; agentId?: string };
  const { threads, error, refresh } = useThreads(space.id as ProjectId);
  const version = useThreadsVersion();
  const now = useMinute();
  const rows = useMemo(() => sidebarThreads(threads), [threads]);

  // ProjectList re-reads the lists when the Desk moves (bumpThreads); follow the same version.
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    refresh();
  }, [version, refresh]);

  if (error) return <p className={styles.rowError}>Couldn't load chats · {error}</p>;
  if (!rows.length) return <Hint />;
  return (
    <>
      {rows.map((t) => (
        <ThreadRow
          key={t.id}
          thread={t}
          glyph={threadGlyph(t, desk.get(t.id))}
          age={age(t.updatedAt, now)}
          current={params.threadId === t.id && !params.agentId}
          agentId={params.threadId === t.id ? params.agentId : undefined}
        />
      ))}
    </>
  );
}

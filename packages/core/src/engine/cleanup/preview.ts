// `cleanup.preview` (protocol.md §5.3b): what removing a selection means, for the confirm step. A
// selected project brings every thread in it; each thread says what keeps it here for now
// (`blocked`) or what goes that wasn't kept (`loses`). Removed and unknown ids are left out.
import {
  attemptTitle,
  type CleanupProject,
  type CleanupThread,
  type Project,
  type Thread,
} from "@mythra/protocol";
import { isChats } from "../chats.ts";
import type { EngineCore } from "../core.ts";
import { loadProject, parseDocs } from "../rows.ts";
import { blockedReason, loadRoot, lossOf, planThread } from "./plan.ts";

/** Git status runs in a few worktrees at a time, not in all of them at once. */
const AT_ONCE = 4;

async function mapLimit<T, R>(xs: readonly T[], fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  const worker = async () => {
    while (next < xs.length) {
      const i = next++;
      out[i] = await fn(xs[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, xs.length) }, worker));
  return out;
}

async function describe(
  core: EngineCore,
  root: Thread,
  alsoGoing: ReadonlySet<string>,
): Promise<CleanupThread> {
  const plan = await planThread(core, root, alsoGoing);
  const blocked = await blockedReason(core, plan);
  const loses = blocked ? null : await lossOf(core, plan);
  return {
    id: root.id,
    rev: root.rev,
    projectId: root.projectId,
    title: attemptTitle(root),
    state: root.state,
    subagents: plan.threads.length - 1,
    ...(blocked ? { blocked } : {}),
    ...(loses ? { loses } : {}),
  };
}

export async function cleanupPreview(
  core: EngineCore,
  p: { projects: readonly string[]; threads: readonly string[] },
): Promise<{ projects: CleanupProject[]; threads: CleanupThread[] }> {
  const projects: { project: Project; roots: Thread[] }[] = [];
  for (const id of new Set(p.projects)) {
    const project = await loadProject(core.store, id);
    if (!project || project.state === "removed" || isChats(project)) continue;
    const roots = parseDocs<Thread>(
      await core.store.all(
        `SELECT doc FROM threads WHERE project_id = ? AND parent_thread_id IS NULL
           AND json_extract(doc, '$.removedAt') IS NULL ORDER BY updated_at DESC, id`,
        [project.id],
      ),
    );
    projects.push({ project, roots });
  }
  const inProjects = new Set(projects.map((x) => x.project.id as string));
  const loose: Thread[] = [];
  for (const id of new Set(p.threads)) {
    const root = await loadRoot(core, id);
    if (root && !root.removedAt && !inProjects.has(root.projectId)) loose.push(root);
  }
  const all = [...projects.flatMap((x) => x.roots), ...loose];
  const alsoGoing = new Set(all.map((t) => t.id as string));
  const described = new Map(
    (await mapLimit(all, (t) => describe(core, t, alsoGoing))).map((d) => [d.id as string, d]),
  );
  const pick = (t: Thread) => described.get(t.id) as CleanupThread;
  return {
    projects: projects.map(({ project, roots }) => ({
      id: project.id,
      rev: project.rev,
      name: project.name,
      threads: roots.map(pick),
    })),
    threads: loose.map(pick),
  };
}

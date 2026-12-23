// What the new-thread screen knows about where a project's next thread starts (H3): the branches, the one
// chosen, and what's uncommitted in the project folder. The engine reads it when the screen opens, when
// the window comes back to the front (the user may have committed or switched meanwhile) and after a commit.
import type { EntityOf } from "@mythra/client";
import { useEffect, useState } from "react";
import { startsIn } from "../composer/startsIn.ts";
import { useEngineQuery } from "../project/data.ts";

export interface Start {
  /** Local branches to choose from; empty while they're read, and when a thread works in the folder. */
  branches: readonly string[];
  /** The branch checked out in the project folder. */
  current: string | null;
  /** Where the thread starts and its work lands: the user's choice, else the current branch. */
  branch: string | null;
  choose: (branch: string) => void;
  /** Uncommitted changes the thread wouldn't see, unless the user already said that's fine. */
  unseen: { count: number; files: readonly string[] } | null;
  startAnyway: () => void;
  refresh: () => void;
}

export function useStart(project: EntityOf<"project"> | null): Start {
  const separate =
    project !== null && project.state === "ready" && startsIn(project) === "newWorktree";
  const id = separate ? project.id : null;
  const { data, refresh } = useEngineQuery("project.gitState", id && { projectId: id });
  const [chosen, setChosen] = useState<{ id: string; branch: string }>();
  const [fine, setFine] = useState<string>();
  useEffect(() => {
    if (!id) return;
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [id, refresh]);

  const branches = data?.branches ?? [];
  const picked = chosen?.id === id && branches.includes(chosen?.branch ?? "") ? chosen : undefined;
  const current = data?.current ?? null;
  const branch = picked?.branch ?? current ?? data?.fallback ?? null;
  const changes = data?.uncommitted;
  const unseen = changes && changes.count > 0 && branch === current && fine !== id ? changes : null;
  return {
    branches,
    current,
    branch,
    choose: (b) => id && setChosen({ id, branch: b }),
    unseen,
    startAnyway: () => id && setFine(id),
    refresh,
  };
}

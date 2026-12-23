// The one-time offer to set up Git in a project added before every project was a repository, or in a
// repository without a commit. It asks first: a click writes to a folder the user knows as it is.
// Nothing waits for the answer; until then threads work in the folder, as they did.
import type { EntityOf } from "@mythra/client";
import { useState } from "react";
import { Note } from "../composer/parts.tsx";
import { SET_UP_GIT, setupText, useSetUpGit } from "../project/gitSetup.ts";
import { Button } from "../ui/Button.tsx";
import { plain } from "./plain.ts";

const KEY = "mythra.setUpGit.notNow.v1";

function notNow(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(kept) ? kept.map(String) : [];
  } catch {
    return [];
  }
}

export function SetUpGitNote({ project }: { project: EntityOf<"project"> }) {
  const setUp = useSetUpGit(project.id);
  const [hidden, setHidden] = useState(() => notNow().includes(project.id));
  const [read, setRead] = useState(false);
  const { outcome } = setUp;

  if (outcome) {
    if (read) return null;
    return (
      <Note tone={outcome.problem ? "error" : undefined} dismiss={() => setRead(true)}>
        {setupText(outcome)}
      </Note>
    );
  }
  const unborn = project.kind === "git" && project.hasCommit === false;
  if (hidden || project.state !== "ready" || (project.kind !== "folder" && !unborn)) return null;
  if (setUp.error) return <Note tone="error">{plain(setUp.error)}</Note>;
  const words = SET_UP_GIT[unborn ? "unborn" : "folder"];
  return (
    <Note
      actions={
        <>
          <Button size="sm" busy={setUp.pending} onClick={() => void setUp.run()}>
            {words.action}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setHidden(true);
              try {
                localStorage.setItem(KEY, JSON.stringify([...new Set([...notNow(), project.id])]));
              } catch {
                // Storage blocked: it's asked again next time.
              }
            }}
          >
            Not now
          </Button>
        </>
      }
    >
      {words.why}
    </Note>
  );
}

// Keeping CLAUDE.md importing AGENTS.md (decisions/0004). On: `instructions.link` against the
// revisions on screen. Off: CLAUDE.md gets its own copy of the text in place of the import, written
// against CLAUDE.md's revision. Two files that differ are linked only after the user picks how.
import type { CallResult } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { useRef, useState } from "react";
import { useClient } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Switch } from "../ui/Switch.tsx";
import { unlinkClaude } from "./config.ts";
import { message } from "./data.ts";
import styles from "./Editor.module.css";

type Overview = CallResult<"instructions.overview">;
export type SyncStatus = Overview["sync"][number];
type Resolution = "useAgents" | "useClaude" | "keepBoth";

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** The folder's sync status for a file that is its AGENTS.md or CLAUDE.md. */
export function syncFor(overview: Overview, path: string): SyncStatus | undefined {
  const p = norm(path);
  return overview.sync.find((s) => norm(s.agents.path) === p || norm(s.claude.path) === p);
}

/** A path relative to the project root, `/`-separated ("" for the root itself). */
export function relTo(root: string, path: string): string {
  const r = norm(root);
  const p = path.replace(/\\/g, "/");
  return norm(p) === r ? "" : p.slice(r.length).replace(/^\/+/, "");
}

function useSyncActions(projectId: ProjectId, root: string, sync: SyncStatus, onDone: () => void) {
  const client = useClient();
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (fn: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError(undefined);
    try {
      await fn();
    } catch (err) {
      setError(message(err));
    } finally {
      lock.current = false;
      setPending(false);
      onDone();
    }
  };
  const link = (resolution?: Resolution) =>
    run(() =>
      client.call("instructions.link", {
        projectId,
        dir: relTo(root, sync.dir),
        expected: {
          agents: sync.agents.revision ? String(sync.agents.revision) : null,
          claude: sync.claude.revision ? String(sync.claude.revision) : null,
        },
        ...(resolution ? { resolution } : {}),
      }),
    );
  const unlink = () =>
    run(async () => {
      const claudeRel = relTo(root, sync.claude.path);
      const [claude, agents] = await Promise.all([
        client.call("instructions.read", { projectId, path: claudeRel }),
        client.call("instructions.read", { projectId, path: relTo(root, sync.agents.path) }),
      ]);
      const text = unlinkClaude(String(claude.text), String(agents.text));
      if (text === null) throw new Error("CLAUDE.md imports AGENTS.md in a way Mythra can't undo.");
      await client.call("instructions.write", {
        projectId,
        relPath: claudeRel,
        text,
        // The revision we just read: if CLAUDE.md changes in between, this is refused.
        expectedRevision: claude.revision ? String(claude.revision) : null,
      });
    });
  return { link, unlink, pending, error };
}

export function SyncSwitch({
  projectId,
  root,
  sync,
  onDone,
}: {
  projectId: ProjectId;
  root: string;
  sync: SyncStatus;
  onDone: () => void;
}) {
  const act = useSyncActions(projectId, root, sync, onDone);
  const on = sync.state === "linked";
  const can = sync.state !== "none" && sync.state !== "diverged";
  const where = relTo(root, sync.dir);
  const label = `Keep ${where ? `${where}/` : ""}CLAUDE.md importing AGENTS.md`;
  return (
    <>
      <Switch
        checked={on}
        label={label}
        disabled={!can || act.pending}
        onChange={(v) => void (v ? act.link() : act.unlink())}
      />
      <span>
        {act.error ??
          (on
            ? "CLAUDE.md imports AGENTS.md: Claude Code and Codex read the same rules"
            : sync.state === "agentsOnly"
              ? "Claude Code reads CLAUDE.md, which doesn't exist yet. Turn on to share these rules"
              : sync.state === "claudeOnly"
                ? "Codex reads AGENTS.md, which doesn't exist yet. Turn on to share these rules"
                : sync.state === "mirrored"
                  ? "Both files say the same today, but they can drift. Turn on to keep one copy"
                  : sync.state === "diverged"
                    ? "AGENTS.md and CLAUDE.md say different things"
                    : label)}
      </span>
    </>
  );
}

export function SyncNote({
  projectId,
  root,
  sync,
  onDone,
}: {
  projectId: ProjectId;
  root: string;
  sync: SyncStatus;
  onDone: () => void;
}) {
  const act = useSyncActions(projectId, root, sync, onDone);
  if (sync.state !== "diverged") return null;
  const where = relTo(root, sync.dir);
  return (
    <div className={styles.note}>
      <Icon name="x-circle" size={14} />
      <span className={styles.noteText}>
        {where ? `${where}/` : ""}AGENTS.md and CLAUDE.md say different things, so Codex and Claude
        Code read different rules. {act.error}
      </span>
      <Button
        size="sm"
        title="CLAUDE.md becomes an import of AGENTS.md; its own text is replaced"
        disabled={act.pending}
        onClick={() => void act.link("useAgents")}
      >
        Use AGENTS.md
      </Button>
      <Button
        size="sm"
        title="AGENTS.md gets CLAUDE.md's text, and CLAUDE.md imports it"
        disabled={act.pending}
        onClick={() => void act.link("useClaude")}
      >
        Use CLAUDE.md
      </Button>
      <Button
        size="sm"
        variant="ghost"
        title="CLAUDE.md imports AGENTS.md and keeps its own text below the import"
        disabled={act.pending}
        onClick={() => void act.link("keepBoth")}
      >
        Keep both
      </Button>
    </div>
  );
}

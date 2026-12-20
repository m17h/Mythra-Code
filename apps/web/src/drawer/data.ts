import { type EntityOf, selectThread } from "@mythra/client";
import { SHELL_COMMANDS, type ThreadId } from "@mythra/protocol";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useMemo } from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import type { Link } from "./links.ts";

/**
 * What the drawer and the Run control read: the thread's Run session (Run belongs to the checkout,
 * so a session another thread started there counts too), the project's Run config and its latest
 * "Find run command", and the thread's terminals. All of it comes from the engine's topics; the UI
 * never guesses a state from a timer.
 */
export type RunSession = EntityOf<"runSession">;
export type Terminal = EntityOf<"terminal">;
export type RunFind = EntityOf<"runFind">;

const LIVE: ReadonlySet<string> = new Set(["awaitingApproval", "preparing", "running", "stopping"]);
export const isLive = (s: RunSession | undefined) => s !== undefined && LIVE.has(s.status);

/** The live session if there is one, else the one that started last. */
export function currentRun(
  sessions: Iterable<RunSession>,
  threadId: string,
  checkoutId: string | null | undefined,
): RunSession | undefined {
  let best: RunSession | undefined;
  for (const s of sessions) {
    const mine = checkoutId ? s.checkoutId === checkoutId : s.threadId === threadId;
    if (!mine) continue;
    if (!best) best = s;
    else if (isLive(s) !== isLive(best)) best = isLive(s) ? s : best;
    else if ((s.startedAt ?? "") > (best.startedAt ?? "") || s.id > best.id) best = s;
  }
  return best;
}

export function useRun(threadId: string) {
  const thread = useSelector((s) => selectThread(s, threadId as ThreadId));
  const sessions = useSelector((s) => s.entities.runSession);
  const run = useMemo(
    () => currentRun(sessions.values(), threadId, thread?.checkoutId),
    [sessions, threadId, thread?.checkoutId],
  );
  return { thread, run };
}

/** The project's Run config and latest Find. Opens the project topic while mounted. */
export function useRunConfig(projectId: string | undefined) {
  const client = useClient();
  useEffect(() => {
    if (!projectId) return;
    return client.subscribe("project", { projectId }).unsubscribe;
  }, [client, projectId]);
  const config = useSelector((s) => (projectId ? s.entities.runConfig.get(projectId) : undefined));
  const finds = useSelector((s) => s.entities.runFind);
  const find = useMemo(() => {
    let last: RunFind | undefined;
    for (const f of finds.values()) {
      if (f.projectId === projectId && (!last || f.createdAt > last.createdAt)) last = f;
    }
    return last;
  }, [finds, projectId]);
  const project = useSelector((s) => (projectId ? s.entities.project.get(projectId) : undefined));
  return { config, find, project };
}

/** The thread's terminals, oldest first; closed ones are gone. */
export function useTerminals(threadId: string): Terminal[] {
  const all = useSelector((s) => s.entities.terminal);
  return useMemo(
    () =>
      [...all.values()]
        .filter((t) => t.threadId === threadId && t.status !== "closed")
        .sort((a, b) => (a.id < b.id ? -1 : 1)),
    [all, threadId],
  );
}

/** "PowerShell", "Git Bash": what a person calls the shell, from the engine's shell path. */
export function shellName(shell: string | undefined): string {
  if (!shell || shell === "default") return "Shell";
  const base = (shell.split(/[\\/]/).pop() ?? shell).replace(/\.exe$/i, "").toLowerCase();
  if (base === "pwsh" || base === "powershell") return "PowerShell";
  if (base === "cmd") return "Command Prompt";
  if (base === "bash" && /git/i.test(shell)) return "Git Bash";
  if (base === "wsl") return "WSL";
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/** Opens a link from output: URLs in the browser, files in the user's editor (through the shell). */
export async function openLink(link: Link): Promise<void> {
  if (link.kind === "url") {
    if (isTauri()) await invoke(SHELL_COMMANDS.openUrl, { url: link.target });
    else window.open(link.target, "_blank", "noopener,noreferrer");
    return;
  }
  if (!isTauri()) throw new Error("Files open in your editor from the desktop app.");
  await invoke(SHELL_COMMANDS.openInEditor, {
    path: link.target,
    ...(link.line ? { line: link.line } : {}),
    ...(link.column ? { column: link.column } : {}),
  });
}

/** The words for an error from the shell or the engine. */
export function errorText(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) return String(err.message);
  return String(err);
}

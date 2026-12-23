// The UI dev harness's accounts (M3.38): Claude and Codex each get a second sign-in, "Work", signed
// in through Settings' own flow (the fake sign-in in account-slot.ts), and the user's own is called
// "Personal". Claude's Personal is at its 5-hour limit (ui-engine.ts), and a thread on it stopped
// there, so that thread offers to continue on Work. Nothing here moves a thread.
import type { engine } from "@mythra/core";
import type { ProviderInfo } from "@mythra/protocol";
import { limitTurn } from "./scripts.ts";
import { askFirst, ok, poll, type Slots, until } from "./seed-kit.ts";

interface Scene {
  e: engine.Engine;
  slots: Slots;
  /** Where the thread that stopped at its limit goes. */
  projectId: string;
  /** When Claude's Personal account can work again: its 5-hour window's reset. */
  retryAt: string;
  log: (line: string) => void;
}

export async function seedAccounts(s: Scene): Promise<void> {
  for (const provider of ["claude", "codex"] as const) {
    await onSettings(s.e, "accounts.rename", { provider, accountId: "main", name: "Personal" });
    const { accountId } = await onSettings<{ accountId: string }>(s.e, "accounts.add", {
      provider,
      name: "Work",
    });
    const signIn = { provider, accountId, cols: 100, rows: 24 };
    const { terminalId } = await ok<{ terminalId: string }>(s.e, "accounts.signIn", signIn);
    await until(`${provider}'s Work account signed in`, async () => {
      const p = (await s.e.snapshot("providers", {})).snapshot as { providers: ProviderInfo[] };
      const info = p.providers.find((x) => x.id === provider);
      return info?.accounts?.find((a) => a.id === accountId)?.status === "ready";
    });
    await ok(s.e, "terminal.close", { terminalId });
    s.log(`seeded: ${provider} account Work`);
  }

  const opened = s.slots.claude.slot.next({ turns: [limitTurn(s.retryAt)] });
  const title = "Write the 2.0 migration guide";
  const { threadId } = await ok<{ threadId: string }>(s.e, "thread.create", {
    projectId: s.projectId,
    title,
    binding: askFirst(s, "claude"),
    checkout: { kind: "projectFolder" },
    message: { text: `${title}. One section per breaking change.` },
  });
  await opened;
  await poll(s.e, threadId, (t) => t.turns.some((x) => x.status === "failed"));
  s.log(`seeded: ${title} (stopped at a plan limit) /projects/${s.projectId}/threads/${threadId}`);
}

/** A settings command, against the settings' current revision. */
async function onSettings<T = unknown>(e: engine.Engine, method: string, args: unknown) {
  const row = await e.store.get<{ rev: number }>("SELECT rev FROM settings WHERE id = 1");
  return ok<T>(e, method, args, row?.rev ?? 0);
}

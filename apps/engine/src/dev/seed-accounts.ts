// The UI dev harness's accounts (M3.38): Claude and Codex each get a second sign-in, "Work", signed
// in through Settings' own flow (the fake sign-in in account-slot.ts), and the user's own is called
// "Personal". Claude's Personal is at its 5-hour limit (ui-engine.ts), and a thread on it stopped
// there, so that thread offers to continue on Work. Another of its threads stopped because the sign-in
// was refused, so that one offers to sign in. Nothing here moves a thread.
import type { engine } from "@mythra/core";
import type { ProviderInfo } from "@mythra/protocol";
import type { FakeTurn } from "@mythra/provider-kit";
import { authTurn, limitTurn } from "./scripts.ts";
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
    const { signInId } = await ok<{ signInId: string }>(s.e, "accounts.signIn", signIn);
    await until(`${provider}'s Work account signed in`, async () => {
      const p = (await s.e.snapshot("providers", {})).snapshot as { providers: ProviderInfo[] };
      const info = p.providers.find((x) => x.id === provider);
      const run = info?.signIns?.find((x) => x.id === signInId);
      if (run?.state === "failed") throw new Error(`the sign-in failed: ${run.problem}`);
      return run?.state === "done";
    });
    await ok(s.e, "accounts.cancelSignIn", { signInId });
    s.log(`seeded: ${provider} account Work`);
  }

  const guide = "Write the 2.0 migration guide";
  const limited = await stopped(
    s,
    "claude",
    limitTurn(s.retryAt),
    guide,
    "One section per breaking change.",
  );
  s.log(`seeded: ${guide} (stopped at a plan limit) ${limited}`);
  const totals = "Round totals to the cent";
  const refused = await stopped(s, "claude", authTurn(), totals, "Banker's rounding, please.");
  s.log(`seeded: ${totals} (stopped at a refused sign-in) ${refused}`);
}

/** A thread whose only turn fails; returns its address. */
async function stopped(
  s: Scene,
  provider: keyof Slots,
  turn: FakeTurn,
  title: string,
  more: string,
): Promise<string> {
  const opened = s.slots[provider].slot.next({ turns: [turn] });
  const { threadId } = await ok<{ threadId: string }>(s.e, "thread.create", {
    projectId: s.projectId,
    title,
    binding: askFirst(s, provider),
    checkout: { kind: "projectFolder" },
    message: { text: `${title}. ${more}` },
  });
  await opened;
  await poll(s.e, threadId, (t) => t.turns.some((x) => x.status === "failed"));
  return `/projects/${s.projectId}/threads/${threadId}`;
}

/** A settings command, against the settings' current revision. */
async function onSettings<T = unknown>(e: engine.Engine, method: string, args: unknown) {
  const row = await e.store.get<{ rev: number }>("SELECT rev FROM settings WHERE id = 1");
  return ok<T>(e, method, args, row?.rev ?? 0);
}

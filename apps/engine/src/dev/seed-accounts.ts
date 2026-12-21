// The UI dev harness's accounts (M3.38): Claude and Codex each get a second sign-in, "Work", signed
// in through Settings' own flow (the fake sign-in in account-slot.ts), and the user's own is called
// "Personal". Claude's Personal is at its 5-hour limit (ui-engine.ts), and a thread on it stopped
// there, so that thread offers to continue on Work. Nothing here moves a thread.
import { randomUUID } from "node:crypto";
import type { engine } from "@mythra/core";
import { type Principal, type ProviderInfo, Scope, type ThreadSnapshot } from "@mythra/protocol";
import type { RoutedSlot } from "./routed-adapter.ts";
import { limitTurn } from "./scripts.ts";

/** The fake provider's slots, as seed.ts holds them. */
type Slots = Record<"codex" | "claude", { slot: RoutedSlot; model: string }>;

const PRINCIPAL: Principal = { id: "local:dev-ui", kind: "local", scopes: [...Scope.options] };
const NO_AUTH = { billing: "unknown", label: "", fingerprint: "" } as const;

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

  const { slot, model } = s.slots.claude;
  const modes = slot.adapter.capabilities(model, NO_AUTH).permissionModes;
  const permissionMode = modes.find((m) => m.level === "ask")?.id ?? "ask";
  const opened = slot.next({ turns: [limitTurn(s.retryAt)] });
  const title = "Write the 2.0 migration guide";
  const { threadId } = await ok<{ threadId: string }>(s.e, "thread.create", {
    projectId: s.projectId,
    title,
    binding: { provider: "claude", model, permissionMode },
    checkout: { kind: "projectFolder" },
    message: { text: `${title}. One section per breaking change.` },
  });
  await opened;
  await until(`${title} stopped at the limit`, async () => {
    const t = (await s.e.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
    return t.turns.some((x) => x.status === "failed");
  });
  s.log(`seeded: ${title} (stopped at a plan limit) /projects/${s.projectId}/threads/${threadId}`);
}

async function until(what: string, done: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 30_000;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`seed: never got there: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A settings command, against the settings' current revision. */
async function onSettings<T = unknown>(e: engine.Engine, method: string, args: unknown) {
  const row = await e.store.get<{ rev: number }>("SELECT rev FROM settings WHERE id = 1");
  return ok<T>(e, method, args, row?.rev ?? 0);
}

async function ok<T = unknown>(
  e: engine.Engine,
  method: string,
  args: unknown,
  expectRev?: number,
): Promise<T> {
  const cmd = { id: randomUUID(), ...(expectRev === undefined ? {} : { expectRev }) };
  const r = await e.dispatch(PRINCIPAL, { method, params: { cmd, args } });
  if (!r.ok) throw new Error(`seed: ${method}: ${r.error.message}`);
  return (r.result as { result: T }).result;
}

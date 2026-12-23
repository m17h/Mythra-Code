// Seeds the UI dev harness's engine: two Git sample projects and threads in every state the UI
// draws (a finished work log with commands, a picture and a chart; a Q&A with a diagram; stopped,
// failed, waiting on an approval or a question; running; a parent with sub-agents), chats with
// no project (an answer, one with a diagram, one with HTML pages, one waiting on a question), a
// second account each for Claude and Codex with a thread stopped at a plan limit (seed-accounts.ts),
// this repo's plan with items at work (seed-plan.ts), Done when in each of its states (seed-criteria.ts), a task with
// three attempts and one with two (seed-attempts.ts), second opinions on two of them
// (seed-second-opinion.ts), what Git gets in the way of (seed-git.ts), and Land's scenes (seed-land.ts). Threads are created one at a time, so
// each session takes the script queued for it. Agent tools are called through `/mcp` with the
// session's own credential, as a provider would.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { engine } from "@mythra/core";
import { type Principal, type ProviderInfo, Scope, type ThreadSnapshot } from "@mythra/protocol";
import type { FakeTurn, McpServerConfig } from "@mythra/provider-kit";
import { CHAT_LINKS_TURN, CHAT_QUESTION_TURN } from "./chat-scripts.ts";
import type { RoutedSlot } from "./routed-adapter.ts";
import { samplePng } from "./sample-png.ts";
import * as S from "./scripts.ts";
import { seedAccounts } from "./seed-accounts.ts";
import { seedAttempts, seedPair } from "./seed-attempts.ts";
import { seedCriteria } from "./seed-criteria.ts";
import { ORBIT_FILES, seedGit } from "./seed-git.ts";
import { seedLand } from "./seed-land.ts";
import { LONG_ASKS, LONG_BEFORE, LONG_NEXT } from "./seed-long.ts";
import { writePictures } from "./seed-pictures.ts";
import { planFiles, seedPlan } from "./seed-plan.ts";
import { askToSave, RUN_SETUP_TURN, SHOP_FILES } from "./seed-run.ts";
import { seedSecondOpinions } from "./seed-second-opinion.ts";
import { LAST, SHOWN, SHOWN_TURNS, VISUALS_TURNS } from "./seed-visuals.ts";

const PRINCIPAL: Principal = { id: "local:dev-ui", kind: "local", scopes: [...Scope.options] };
const NO_AUTH = { billing: "unknown", label: "", fingerprint: "" } as const;

export interface Slots {
  codex: { slot: RoutedSlot; model: string };
  claude: { slot: RoutedSlot; model: string };
}

type Provider = keyof Slots;
type Wait = "completed" | "ended" | "running" | "request";

export class Seeder {
  readonly #e: engine.Engine;
  readonly #slots: Slots;
  readonly #log: (line: string) => void;
  readonly #clients: Client[] = [];

  constructor(e: engine.Engine, slots: Slots, log: (line: string) => void) {
    this.#e = e;
    this.#slots = slots;
    this.#log = log;
  }

  async run(projectsDir: string): Promise<void> {
    await this.#codexOnKey();
    const web = await this.#project(join(projectsDir, "acme-web"), WEB_FILES);
    const api = await this.#project(join(projectsDir, "billing-api"), API_FILES);
    const png = samplePng();

    const dark = await this.#thread(web, "codex", "Add a dark mode toggle", S.darkModeTurns(png), {
      wait: "request",
    });
    await this.#tool(dark.server, "mythra_show", {
      title: "Bundle size by route",
      chart: {
        type: "bar",
        labels: ["/", "/settings", "/billing", "/reports"],
        series: [
          { name: "Before", values: [182, 96, 141, 220] },
          { name: "After", values: [176, 92, 139, 205] },
        ],
        unit: " kB",
      },
      caption: "The toggle added 1 kB; the theme refactor saved more.",
    });
    await this.#allow(dark.threadId);
    await this.#until(dark.threadId, "completed");
    await this.#send(dark.threadId, "Make System the default for new visitors.");
    await this.#until(dark.threadId, "completed", 2);

    await this.#thread(api, "claude", "Explain the invoice model", [
      S.INVOICE_TURN,
      ...Array.from({ length: 20 }, () => S.INVOICE_ASK_TURN),
    ]);
    await this.#thread(api, "codex", "Rate limit the public API", [S.RATE_LIMIT_TURN], {
      worktree: true,
      wait: "ended",
    });
    await this.#thread(web, "claude", "Fix the flaky login test", [S.FLAKY_TURN], {
      worktree: true,
      wait: "ended",
    });
    await this.#thread(web, "codex", "Upgrade dependencies", [S.UPGRADE_TURN], {
      worktree: true,
      wait: "request",
    });
    await this.#thread(api, "claude", "Pick a chart library", [S.CHART_QUESTION_TURN], {
      worktree: true,
      wait: "request",
    });
    await this.#subagents(web);
    const router = await this.#thread(api, "claude", "Refactor the router", [S.ROUTER_TURN], {
      worktree: true,
      wait: "running",
    });
    await this.#send(router.threadId, "Also update the docs when you're done.");
    await this.#chats();
    const doneWhen = { ...this.#scene(), projectId: web, dir: join(projectsDir, "acme-web") };
    await seedCriteria(doneWhen).catch((err: Error) =>
      this.#log(`seed: Done when scenes cut short: ${err.message}`),
    );
    // Claude's Personal 5-hour window resets in 2 hours (ui-engine.ts).
    const retryAt = new Date(Date.now() + 2 * 3_600_000).toISOString();
    await seedAccounts({ e: this.#e, slots: this.#slots, projectId: api, retryAt, log: this.#log });
    const planDir = join(projectsDir, "mythra-code");
    const plan = await this.#project(planDir, planFiles());
    await seedPlan({ ...this.#scene(), projectId: plan, dir: planDir }).catch((err: Error) =>
      this.#log(`seed: plan scene cut short: ${err.message}`),
    );
    const ledger = { ...this.#scene(), dir: join(projectsDir, "ledger") };
    await seedAttempts(ledger)
      .then((attempts) => seedSecondOpinions(ledger, attempts))
      .then(() => seedPair(ledger, api))
      .catch((err: Error) => this.#log(`seed: attempts cut short: ${err.message}`));
    const orbitDir = join(projectsDir, "orbit");
    const orbit = await this.#project(orbitDir, ORBIT_FILES);
    await seedGit({ ...this.#scene(), projectId: orbit, dir: orbitDir }).catch((err: Error) =>
      this.#log(`seed: Git scenes cut short: ${err.message}`),
    );
    const shop = await this.#project(join(projectsDir, "corner-shop"), SHOP_FILES, false);
    const setUp = await this.#thread(shop, "claude", "Set up the Run button", [RUN_SETUP_TURN], {
      wait: "running",
    });
    const save = (args: unknown) => this.#tool(setUp.server, "mythra_run_commands", args);
    void askToSave(save).catch(() => {});
    // Land's scenes last: they move acme-web's main. A failure there leaves the rest usable.
    const land = { ...this.#scene(), projectId: web, dir: join(projectsDir, "acme-web") };
    const apiAt = { projectId: api, dir: join(projectsDir, "billing-api") };
    await seedLand({ ...land, api: apiAt }).catch((err: Error) =>
      this.#log(`seed: Land scenes skipped: ${err.message}`),
    );
  }

  /** `--long`: one long conversation whose next answers stream, and a short one to switch to. */
  async runLong(projectsDir: string): Promise<void> {
    await this.#codexOnKey();
    const web = await this.#project(join(projectsDir, "acme-web"), WEB_FILES);
    await this.#thread(web, "claude", "How should we name feature flags?", [S.CHAT_FLAGS_TURN]);
    const asks = { worktree: true, wait: "request" } as const;
    const port = await this.#thread(web, "codex", "Port the session store", [...LONG_ASKS], asks);
    await this.#delegate(port.server, ["done", "Audit open issues for 2.1", "research"]);
    await this.#send(port.threadId, "Then update the docs.");
    const turns = [...LONG_BEFORE, ...LONG_NEXT];
    const { threadId } = await this.#thread(web, "claude", "Walk me through the session", turns);
    for (let n = 2; n <= LONG_BEFORE.length; n++) {
      await this.#send(threadId, "And the next part?");
      await this.#until(threadId, "completed", n);
    }
  }

  #scene() {
    return { e: this.#e, slots: this.#slots, log: this.#log };
  }

  /** Chats: no project, each in its own folder (decisions/0010). */
  async #chats(): Promise<void> {
    await this.#thread(null, "claude", "How should we name feature flags?", [S.CHAT_FLAGS_TURN]);
    const flow = await this.#thread(
      null,
      "codex",
      "Sketch an OAuth sign-in flow",
      S.CHAT_FLOW_TURNS,
      {
        wait: "request",
      },
    );
    await this.#tool(flow.server, "mythra_show", {
      title: "OAuth sign-in",
      mermaid: [
        "sequenceDiagram",
        "  User->>App: Sign in",
        "  App->>Provider: Redirect with state",
        "  Provider->>App: Code",
        "  App->>Provider: Code + verifier",
        "  Provider->>App: Tokens",
      ].join("\n"),
    });
    await this.#allow(flow.threadId);
    await this.#until(flow.threadId, "completed");
    await this.#thread(null, "claude", "Where is the dev server?", [CHAT_LINKS_TURN]);
    const pages = await this.#thread(null, "claude", "Show me with pages", [
      ...VISUALS_TURNS,
      ...SHOWN_TURNS,
    ]);
    for (let n = 2; n <= VISUALS_TURNS.length; n++) {
      await this.#send(pages.threadId, "And the next one?");
      await this.#until(pages.threadId, "completed", n);
    }
    const { checkout } = (await this.#e.snapshot("thread", { threadId: pages.threadId }))
      .snapshot as ThreadSnapshot;
    if (checkout) writePictures(checkout.path);
    let last = "";
    for (const [i, { show }] of SHOWN.entries()) {
      await this.#send(pages.threadId, "Show me that one too.");
      await this.#until(pages.threadId, "request");
      for (const args of show) {
        const shown = await this.#tool(pages.server, "mythra_show", {
          ...args,
          ...(args.replaces === LAST ? { replaces: last } : {}),
        });
        last = (JSON.parse(shown) as { itemId: string }).itemId;
      }
      await this.#allow(pages.threadId);
      await this.#until(pages.threadId, "completed", VISUALS_TURNS.length + i + 1);
    }
    await this.#thread(null, "claude", "Plan a team offsite", [CHAT_QUESTION_TURN], {
      wait: "request",
    });
  }

  async close(): Promise<void> {
    for (const c of this.#clients) await c.close().catch(() => {});
  }

  /** A parent on Codex delegating three tasks to Claude children: done, running, failed. */
  async #subagents(projectId: string): Promise<void> {
    const parent = await this.#thread(projectId, "codex", "Plan the 2.1 release", S.PARENT_TURNS, {
      worktree: true,
      wait: "request",
    });
    const tasks = [
      ["done", "Audit open issues for 2.1", "research"],
      ["running", "Draft the release notes", "general"],
      ["failed", "Check the bundle size", "test"],
    ] as const;
    for (const task of tasks) await this.#delegate(parent.server, task);
    await this.#allow(parent.threadId);
  }

  async #delegate(
    server: McpServerConfig | null,
    [kind, title, role]: readonly [keyof typeof S.CHILD_TURNS, string, string],
  ): Promise<void> {
    const opened = this.#slots.claude.slot.next({ turns: [S.CHILD_TURNS[kind]] });
    await this.#tool(server, "mythra_delegate", {
      task: `${title}. Report what you find.`,
      title,
      role,
      target: { providerId: "claude", model: this.#slots.claude.model },
      clientRequestId: `dev-ui-${kind}`,
    });
    await opened;
  }

  /**
   * Codex bills its API key, as the harness's Codex did before Claude and Codex offered the choice
   * (M3.32): usage then has costs to show and limits to apply. Claude stays on its sign-in.
   */
  async #codexOnKey(): Promise<void> {
    await this.#ok("providers.setKey", { provider: "codex", key: "sk-proj-dev-ui-harness" });
    const row = await this.#e.store.get<{ rev: number }>("SELECT rev FROM settings WHERE id = 1");
    const patch = {
      providers: { codex: { billing: "apiKey" } },
      // Someone with all this has been through the first-run setup, unless `--returning` shows it.
      ...(process.env.MYTHRA_DEV_RETURNING === "1" ? {} : { onboarding: { state: "finished" } }),
    };
    await this.#ok("settings.update", { patch }, row?.rev ?? 0);
    const end = Date.now() + 30_000;
    for (;;) {
      const s = (await this.#e.snapshot("providers", {})).snapshot as { providers: ProviderInfo[] };
      const codex = s.providers.find((p) => p.id === "codex");
      if (codex?.status === "ready" && codex.auth.billing === "apiKey") return;
      if (Date.now() > end) throw new Error("seed: Codex never moved to its API key");
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** Allows the thread's open approval once (the turn waited there for an agent tool call). */
  async #allow(threadId: string): Promise<void> {
    const s = (await this.#e.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
    const r = s.requests.find((x) => x.state === "open");
    const option = r?.options.find((o) => o.kind === "allow");
    if (!r || !option) throw new Error(`seed: ${threadId} has no approval to allow`);
    await this.#ok(
      "request.answer",
      { requestId: r.id, answer: { kind: "approval", optionId: option.id } },
      r.rev,
    );
  }

  async #project(dir: string, files: Record<string, string>, trusted = true): Promise<string> {
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(join(dir, rel, ".."), { recursive: true });
      writeFileSync(join(dir, rel), body);
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: dir,
        stdio: "pipe",
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
      });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "dev-ui@example.invalid");
    git("config", "user.name", "Dev UI");
    git("config", "commit.gpgsign", "false");
    git("add", ".");
    git("commit", "-q", "-m", "Initial commit");
    const { projectId } = await this.#ok<{ projectId: string }>("project.add", { path: dir });
    if (!trusted) return projectId; // as a project the user just added
    const row = await this.#e.store.get<{ rev: number }>("SELECT rev FROM projects WHERE id = ?", [
      projectId,
    ]);
    await this.#ok("project.trust", { projectId, trusted: true }, row?.rev);
    return projectId;
  }

  /** A thread in the project, or a chat when `projectId` is null. */
  async #thread(
    projectId: string | null,
    provider: Provider,
    title: string,
    turns: FakeTurn[],
    o: { worktree?: boolean; wait?: Wait } = {},
  ): Promise<{ threadId: string; server: McpServerConfig | null }> {
    const { slot, model } = this.#slots[provider];
    // The provider's own "ask first" mode: mode ids are provider-native.
    const modes = slot.adapter.capabilities(model, NO_AUTH).permissionModes;
    const permissionMode = modes.find((m) => m.level === "ask")?.id ?? "ask";
    const opened = slot.next({ turns });
    const binding = { provider, model, permissionMode };
    const { threadId } = await this.#ok<{ threadId: string }>(
      projectId === null ? "chat.create" : "thread.create",
      projectId === null
        ? { binding, message: { text: title } }
        : {
            projectId,
            title,
            binding,
            checkout: o.worktree ? { kind: "newWorktree" } : { kind: "projectFolder" },
            message: { text: firstMessage(title) },
          },
    );
    const server = await opened;
    await this.#until(threadId, o.wait ?? "completed");
    this.#log(`seeded: ${title}`);
    return { threadId, server };
  }

  async #send(threadId: string, text: string): Promise<void> {
    await this.#ok("turn.send", { threadId, input: { text } });
  }

  /** Waits until the thread's turns reach `wait` (`count` turns for `completed`). */
  async #until(threadId: string, wait: Wait, count = 1): Promise<void> {
    const end = Date.now() + 30_000;
    for (;;) {
      const s = (await this.#e.snapshot("thread", { threadId })).snapshot as ThreadSnapshot;
      const st = s.turns.map((t) => t.status);
      const ok =
        wait === "completed"
          ? st.filter((x) => x === "completed").length >= count
          : wait === "ended"
            ? st.some((x) => ["failed", "interrupted", "cancelled", "completed"].includes(x))
            : wait === "running"
              ? st.includes("running")
              : s.requests.some((r) => r.state === "open");
      if (ok) return;
      if (Date.now() > end) throw new Error(`seed: ${threadId} never reached ${wait} (${st})`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  async #tool(server: McpServerConfig | null, name: string, args: unknown): Promise<string> {
    if (!server) throw new Error(`seed: no /mcp server for ${name}`);
    const c = new Client({ name: "mythra-dev-ui", version: "1.0.0" });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(server.url), {
        requestInit: { headers: server.headers },
      }),
    );
    this.#clients.push(c);
    const r = (await c.callTool({ name, arguments: args as Record<string, unknown> })) as {
      isError?: boolean;
      content: { text?: string }[];
    };
    if (r.isError) throw new Error(`seed: ${name} failed: ${r.content[0]?.text ?? ""}`);
    return r.content[0]?.text ?? "";
  }

  async #ok<T = unknown>(method: string, args: unknown, expectRev?: number): Promise<T> {
    const cmd = { id: randomUUID(), ...(expectRev === undefined ? {} : { expectRev }) };
    const r = await this.#e.dispatch(PRINCIPAL, { method, params: { cmd, args } });
    if (!r.ok) throw new Error(`seed: ${method}: ${r.error.message}`);
    return (r.result as { result: T }).result;
  }
}

function firstMessage(title: string): string {
  return `${title}. Keep the change small and run the tests.`;
}

const WEB_FILES: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "acme-web", version: "0.4.0", private: true, scripts: { dev: "vite", test: "vitest run" } }, null, 2)}\n`,
  "README.md": "# acme-web\n\nThe Acme customer dashboard.\n",
  "src/theme.ts":
    'export type Mode = "light" | "dark" | "system";\n\nexport let mode: Mode = "system";\n',
  "src/components/Header.tsx":
    'export function Header() {\n  return <header className="header">Acme</header>;\n}\n',
  "src/login.test.ts": 'import { it } from "vitest";\n\nit("remembers the session", () => {});\n',
};

const API_FILES: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "billing-api", version: "1.2.0", private: true }, null, 2)}\n`,
  "README.md": "# billing-api\n\nInvoices, payments and customers.\n",
  "src/invoice.ts":
    "export interface Invoice {\n  id: string;\n  lines: { unitPrice: number; quantity: number }[];\n}\n",
  "src/router.ts": "export const routes = [];\n",
};

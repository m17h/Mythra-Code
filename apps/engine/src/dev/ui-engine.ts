// The UI dev harness's engine process (started by dev-ui.ts, never bundled): the composed engine
// with the scripted fake provider in every slot and `dev: true`, so the Vite dev origin is allowed.
// OpenRouter's slot needs a key first, as the real one does (the harness's in-memory keychain), and
// Claude's and Codex's offer the billing choice with a key entry each (billing-slot.ts), and take
// a second sign-in each, "Work", whose windows are account-slot.ts's; signing in is sign-in-slot.ts's.
// Cursor isn't installed, unless `--all-providers` sets it and OpenRouter up from the start.
// It seeds sample data, prints MYTHRA_DEV_UI_READY, and stops when its stdin closes (the harness
// exited or was killed), ending its own provider processes on the way out.
//
//   MYTHRA_HOME=<run>/home MYTHRA_DEV_UI_RUN=<run> node apps/engine/src/dev/ui-engine.ts
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { PermissionMode } from "@mythra/protocol";
import { CLAUDE_PERMISSION_MODES } from "@mythra/provider-claude";
import { PERMISSION_MODES as CODEX_PERMISSION_MODES } from "@mythra/provider-codex";
import type { DetectResult, FakeScript, ProviderAdapter } from "@mythra/provider-kit";
import { memoryBackend } from "@mythra/voice";
import {
  createFileLog,
  createShutdown,
  EXIT_LOCKED,
  enginePaths,
  resolveHome,
} from "../bootstrap/index.ts";
import { startComposedEngine } from "../compose.ts";
import { createFeaturePorts } from "../features/index.ts";
import { withDevAccounts } from "./account-slot.ts";
import { withBillingChoice } from "./billing-slot.ts";
import { cursorDevAdapter } from "./cursor-slot.ts";
import { fakeGh } from "./fake-gh.ts";
import { fakeGitHub } from "./fake-github.ts";
import { fakeProgram } from "./fake-program.ts";
import { openRouterDevAdapter } from "./openrouter-slot.ts";
import { RoutedSlot } from "./routed-adapter.ts";
import { DEFAULT_TURN } from "./scripts.ts";
import { Seeder } from "./seed.ts";
import { slowAgent } from "./slow-agent.ts";

const run = process.env.MYTHRA_DEV_UI_RUN;
if (!run || !process.env.MYTHRA_HOME) {
  console.error("ui-engine.ts is started by `pnpm dev:ui` (MYTHRA_HOME and MYTHRA_DEV_UI_RUN).");
  process.exit(64);
}
const paths = enginePaths(resolveHome());
mkdirSync(paths.home, { recursive: true });
const log = createFileLog(paths.logDir);
const say = (line: string) => process.stdout.write(`${line}\n`);
const shutdown = createShutdown({ log, budgetMs: 8_000 });
shutdown.installSignalHandlers();
process.stdin.on("end", () => void shutdown.shutdown("dev-ui harness ended"));
process.stdin.resume();

// Each slot reports its real provider's permission modes, so the access picker reads as it will.
const base = (
  billing: "apiKey" | "subscription",
  model: string,
  permissionModes: PermissionMode[],
  plan = "Subscription",
): FakeScript => ({
  session: { billing, model, authLabel: billing === "apiKey" ? "API key" : plan },
  turns: [DEFAULT_TURN, DEFAULT_TURN, DEFAULT_TURN],
  permissionModes,
});
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
// What Claude Code lists, as recorded (CLAUDE-085). With `--old-claude`, a version that runs the 5.6 models
// but only lists 5.5. The newest Opus is the default either way.
const oldClaude = process.env.MYTHRA_DEV_OLD_CLAUDE === "1";
const newest = oldClaude ? "5.5" : "5.6";
const unlisted = (id: string, label: string) =>
  oldClaude
    ? [
        {
          ...{ id, label, efforts: EFFORTS, pricingKey: id, unlisted: true },
          ...(id.startsWith("claude-opus") ? { default: true } : {}),
        },
      ]
    : [];
const slots = {
  codex: {
    model: "gpt-6.3-astra",
    slot: new RoutedSlot(
      base("subscription", "gpt-6.3-astra", CODEX_PERMISSION_MODES, "ChatGPT Pro 100"),
      [
        { id: "gpt-6.3-astra", label: "GPT-6.3", default: true, efforts: EFFORTS.slice(0, 4) },
        { id: "gpt-6-luna", label: "GPT-6 Luna", efforts: ["low", "high"] },
      ],
      { displayName: "Codex", logo: "codex" },
    ),
  },
  claude: {
    model: "opus",
    slot: new RoutedSlot(
      base("subscription", "opus", CLAUDE_PERMISSION_MODES, "Claude Ultra"),
      [
        {
          ...{ id: "opus", label: `Opus ${newest}`, efforts: EFFORTS },
          pricingKey: `claude-opus-${newest.replace(".", "-")}`,
          ...(oldClaude ? {} : { default: true }),
        },
        ...unlisted("claude-opus-5-6", "Opus 5.6"),
        { id: "fable", label: "Fable 5.2", efforts: EFFORTS },
        { id: "sonnet", label: `Sonnet ${newest}`, efforts: EFFORTS },
        ...unlisted("claude-sonnet-5-6", "Sonnet 5.6"),
        { id: "haiku", label: "Haiku 5.5" },
      ],
      { displayName: "Claude Code", logo: "claude" },
    ),
  },
};

// Dictation's key and OpenRouter's: one entry, as in the app.
const keyStore = memoryBackend();
const allProviders = process.env.MYTHRA_DEV_ALL_PROVIDERS === "1";
if (allProviders)
  await keyStore.write(JSON.stringify({ v: 1, provider: "openrouter", key: "sk-or-dev" }));
const cursor = cursorDevAdapter(
  base("subscription", "auto", CLAUDE_PERMISSION_MODES, "Cursor Pro"),
  allProviders,
  { run, home: join(run, "user-home", ".cursor") },
);
const openrouter = openRouterDevAdapter(
  base("apiKey", "anthropic/claude-sonnet-4.5", CODEX_PERMISSION_MODES),
  keyStore,
);

// The keys Claude and Codex can bill: an entry each, as in the app. The seeder saves Codex's.
const providerKeys = { claude: memoryBackend(), codex: memoryBackend() };
// Plan windows for the sign-ins, reset times counted from when the engine reads them. With
// `--stale-limits` only the first read answers, and Codex's 5-hour window resets 90 s after start.
const later = (days: number, hours = 0) =>
  new Date(Date.now() + (days * 24 + hours) * 3_600_000).toISOString();
const stale = process.env.MYTHRA_DEV_LIMITS === "stale";
const soon = new Date(Date.now() + 90_000).toISOString();
// The user's own sign-ins are the fake home's; the Work accounts' folders are the run's (M3.38).
const userHome = join(run, "user-home");
const codexHome = join(userHome, ".codex");
const claudeSlot: ProviderAdapter = {
  ...slots.claude.slot.adapter,
  async detect(ctx) {
    const found = await slots.claude.slot.adapter.detect(ctx);
    return { ...found, version: oldClaude ? "2.1.346" : "2.1.356" };
  },
};
const adapters = {
  codex: withDevAccounts(
    withBillingChoice(slots.codex.slot.adapter, {
      keys: providerKeys.codex,
      signInLabel: "Your ChatGPT sign-in",
      plan: "ChatGPT Pro 100",
      keyLabel: "OpenAI API key",
      getKeyUrl: "https://platform.openai.com/api-keys",
      vendor: "OpenAI",
      windows: () => [
        stale
          ? { window: "5h", usedPercent: 91, resetsAt: soon }
          : { window: "5h", usedPercent: 12, resetsAt: later(0, 3) },
        { window: "weekly", usedPercent: 44, resetsAt: later(5) },
      ],
      once: stale,
    }),
    {
      mainHome: codexHome,
      signIn: { run, kind: "browser" },
      email: "sam@example.com",
      profiles: [
        {
          email: "sam@acme.example",
          plan: "ChatGPT Business",
          windows: () => [
            { window: "5h", usedPercent: 31, resetsAt: later(0, 4) },
            { window: "weekly", usedPercent: 12, resetsAt: later(3) },
          ],
        },
      ],
    },
  ),
  // Personal is at its 5-hour limit, so the thread that stopped there offers Work (seed-accounts.ts).
  claude: withDevAccounts(
    withBillingChoice(claudeSlot, {
      keys: providerKeys.claude,
      signInLabel: "Your Claude sign-in",
      plan: "Claude Ultra",
      keyLabel: "Anthropic API key",
      getKeyUrl: "https://console.anthropic.com/settings/keys",
      vendor: "Anthropic",
      windows: () => [
        { window: "5h", usedPercent: 100, resetsAt: later(0, 2) },
        { window: "weekly", usedPercent: 16, resetsAt: later(6) },
        { window: "weekly Fable", usedPercent: 22, resetsAt: later(6) },
      ],
      once: stale,
    }),
    {
      mainHome: join(userHome, ".claude"),
      signIn: { run, kind: "terminal" },
      email: "sam@example.com",
      // Work's plan has no Fable window, so the Usage page pools that one for Personal only.
      profiles: [
        {
          email: "sam@acme.example",
          plan: "Claude Team",
          windows: () => [
            { window: "5h", usedPercent: 20, resetsAt: later(0, 4) },
            { window: "weekly", usedPercent: 35, resetsAt: later(3) },
          ],
        },
      ],
    },
  ),
  openrouter,
  cursor,
};
// `--no-agents`: Claude Code isn't installed and Codex isn't signed in, until `<run>/agents-ready`
// exists, as if the user had done both in another window.
if (process.env.MYTHRA_DEV_NO_AGENTS === "1") {
  const missing = (a: ProviderAdapter, found: DetectResult): ProviderAdapter => ({
    ...a,
    // Signing in from Mythra makes Codex ready too.
    detect: async (ctx) => {
      const signedIn = found.status === "signedOut" && existsSync(join(codexHome, "signed-in"));
      return signedIn || existsSync(join(run, "agents-ready")) ? a.detect(ctx) : found;
    },
  });
  adapters.claude = missing(adapters.claude, {
    status: "notInstalled",
    error: "Claude Code isn't installed.",
  });
  adapters.codex = missing(adapters.codex, { status: "signedOut" });
}
if (process.env.MYTHRA_DEV_SLOW_AGENTS === "1") {
  adapters.claude = slowAgent("claude", adapters.claude, say);
  adapters.codex = slowAgent("codex", adapters.codex, say);
}

// Settings › Updates: programs of the harness's own, never the installed Claude Code and Codex. Codex
// has a newer version and Update takes a few seconds; with MYTHRA_DEV_UPDATES=current both are up to
// date (`checking` too, but each check takes 5 seconds), with `fail` the update stops with an error, and
// with `hang` it runs until the harness stops.
const updatesAs = process.env.MYTHRA_DEV_UPDATES;
const upToDate = updatesAs === "current" || updatesAs === "checking";
const checkMs = updatesAs === "checking" ? 5_000 : 0;
const programs = {
  claude: fakeProgram(join(run, "programs"), {
    program: "claude",
    name: "Claude Code",
    installed: upToDate ? "2.1.356" : "2.1.346",
    newest: "2.1.356",
    sideBySide: true,
    outcome: updatesAs === "hang" || updatesAs === "fail" ? updatesAs : "ok",
    error: "Error: getaddrinfo ENOTFOUND downloads.claude.ai",
    stepMs: 2_000,
    checkMs,
  }),
  codex: fakeProgram(join(run, "programs"), {
    program: "codex",
    name: "Codex",
    installed: upToDate ? "0.179.0" : "0.177.1",
    newest: "0.179.0",
    sideBySide: false,
    outcome: updatesAs === "hang" || updatesAs === "fail" ? updatesAs : "ok",
    stepMs: 1_000,
    checkMs,
    method: "npm",
    command: "npm install -g @openai/codex@latest",
  }),
};

// Everything on GitHub goes to a stand-in on this computer. The sample data comes with a sign-in;
// MYTHRA_DEV_GITHUB=out signs out again after it's made. No browser opens to sign in: the user approves by
// themselves after 2 seconds, or never with MYTHRA_DEV_GITHUB=wait (signed out too). With =off it's a
// build without Mythra's OAuth App.
const githubAs = process.env.MYTHRA_DEV_GITHUB;
let seeding = true;
const github = await fakeGitHub(join(run, "github"));
shutdown.onShutdown(() => github.close());

const result = await startComposedEngine({
  paths,
  version: "0.0.0-dev-ui",
  // The only place outside a dev build where the Vite origin is allowed.
  dev: true,
  secureDir: async (dir) => {
    mkdirSync(dir, { recursive: true });
  },
  shutdown,
  log,
  spawnHelper: process.env.MYTHRA_SPAWN || null,
  usedBefore: process.env.MYTHRA_DEV_RETURNING === "1",
  adapters: {
    ...adapters,
    claude: { ...adapters.claude, updates: programs.claude },
    codex: { ...adapters.codex, updates: programs.codex },
  },
  // Never the real gh: a fake one that's signed out, so pull requests need Mythra's own sign-in.
  land: { gh: fakeGh(join(run, "gh"), "acme/web", true).gh },
  detectWaitMs: 5_000,
  // Nobody may be connected for a while; the harness decides when the engine stops.
  timings: { idleMs: 7 * 24 * 60 * 60_000 },
  features: (ctx) =>
    createFeaturePorts({
      dataDir: paths.home,
      reviewsDir: paths.reviews,
      spawner: ctx.spawner,
      stopGraceMs: 300,
      voice: { backend: keyStore, keyChanged: ctx.keyChanged },
      providerKeys: { backends: providerKeys, changed: ctx.providerKeyChanged },
      accounts: {
        changed: ctx.providersChanged,
        // No browser opens for a sign-in here (sign-in-slot.ts).
        launcher: async () => {},
      },
      github: {
        backend: memoryBackend(),
        app: githubAs === "off" ? null : github.app,
        site: github.site,
        open: async (url) => {
          const approve = () => void github.browse(url).catch(() => {});
          if (seeding) approve();
          else if (githubAs !== "wait") setTimeout(approve, 2_000);
        },
      },
      programUpdates: { changed: ctx.programChanged },
      pricing: ctx.pricing,
      relay: { env: { home: join(run, "user-home"), platform: process.platform }, watch: false },
      // The usage history reads no logs unless `--real-usage` asked for this computer's own.
      usageHistory:
        process.env.MYTHRA_DEV_REAL_USAGE === "1"
          ? { accountsRoot: paths.accounts }
          : {
              accountsRoot: paths.accounts,
              roots: {
                claude: [join(run, "user-home", ".claude", "projects")],
                codex: [join(run, "user-home", ".codex", "sessions")],
              },
            },
    }),
});
if (result.kind === "locked") process.exit(EXIT_LOCKED);

const seeder = new Seeder(result.composed.engine, slots, github, say);
shutdown.onShutdown(() => seeder.close());
try {
  // `--first-run`: nothing is seeded, so the app opens on its first-run setup.
  if (process.env.MYTHRA_DEV_LONG === "1") await seeder.runLong(join(run, "projects"));
  else if (process.env.MYTHRA_DEV_AGENTS === "1") await seeder.runAgents(join(run, "projects"));
  else if (process.env.MYTHRA_DEV_FIRST_RUN !== "1") {
    if (githubAs !== "off") await seeder.signIn();
    await seeder.run(join(run, "projects"));
    if (githubAs === "out" || githubAs === "wait") await seeder.signOut();
  }
  seeding = false;
  say(`MYTHRA_DEV_UI_READY ${result.composed.running.info.port}`);
} catch (err) {
  say(`MYTHRA_DEV_UI_FAILED ${(err as Error).stack ?? err}`);
  await shutdown.shutdown("seed failed", 1);
}

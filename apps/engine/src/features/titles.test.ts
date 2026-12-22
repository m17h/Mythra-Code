// Generated thread titles (M3.22, decisions/0007) on a real engine with the fake provider. Each test
// guards a rule the decision names: a user rename is never overwritten by a late title; a failed or
// timed-out call keeps the first-message title; a paused spending limit skips the call; and the
// settings default to titles on and closing the window quitting.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_TITLE_SETTINGS,
  DEFAULT_WINDOW_CLOSE,
  type Settings,
  type Thread,
  type ThreadSnapshot,
  type TitleSettings,
  type Turn,
} from "@mythra/protocol";
import { type FakeScript, hold } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureHarness, type HarnessOptions, until } from "./test-harness.ts";
import { cleanTitle } from "./titles.ts";

let h: FeatureHarness;

afterEach(async () => {
  await h?.close();
});

const MODES: FakeScript["permissionModes"] = [
  { id: "readOnly", label: "Read-only", level: "readOnly" },
  { id: "ask", label: "Ask", level: "ask" },
];
const HAIKU = [{ id: "haiku", label: "Haiku", pricingKey: "claude-haiku-5-5" }];
const LUNA = [{ id: "gpt-6-luna", label: "GPT-6-Luna" }];
const MESSAGE = "please fix the login bug on the settings page\nmore detail here";
const FIRST_LINE = "please fix the login bug on the settings page";

async function thread(threadId: string): Promise<Thread> {
  return ((await h.engine.snapshot("thread", { threadId })).snapshot as ThreadSnapshot).thread;
}

const logged = (text: string) => () => h.errors.some((e) => e.message.includes(text));

async function start(o: HarnessOptions): Promise<string> {
  h = await FeatureHarness.start(o);
  return h.project();
}

describe("generated thread titles", () => {
  it("replace the first-message title once the first turn is accepted", async () => {
    const projectId = await start({
      models: { claude: HAIKU },
      claude: {
        permissionModes: MODES,
        turns: [{ steps: [{ op: "text", text: '"Fix settings page login bug."' }] }],
      },
    });
    const { threadId } = await h.thread(projectId, "claude", MESSAGE);
    // The first line shows at once.
    expect((await thread(threadId)).title).toBe(FIRST_LINE);

    const t = await until(async () => {
      const cur = await thread(threadId);
      return cur.titleSource === "generated" ? cur : null;
    });
    expect(t.title).toBe("Fix settings page login bug");
    // The title's one-off session leaves no history in the user's own provider (CLAUDE-074); the
    // thread's session keeps its history, because resume reads it.
    const scratch = join(h.dataDir, "titles");
    const titleOpen = h.opened.find((c) => c.options.cwd.startsWith(scratch));
    const threadOpen = h.opened.find((c) => !c.options.cwd.startsWith(scratch));
    expect(titleOpen?.options.ephemeral).toBe(true);
    expect(threadOpen?.options.ephemeral).toBeUndefined();
  });

  it("never overwrite a rename made while the call was running", async () => {
    const call = hold();
    const projectId = await start({
      models: { claude: HAIKU },
      claude: {
        permissionModes: MODES,
        turns: [{ steps: [call.step, { op: "text", text: "Late title" }] }],
      },
    });
    const { threadId } = await h.thread(projectId, "claude", MESSAGE);
    // The call's working folder exists once it read the thread and is about to open its session.
    const scratch = join(h.dataDir, "titles");
    await until(() => existsSync(scratch) && readdirSync(scratch).length > 0);
    // The running turn bumps the thread's revision too; send the rename at the current one.
    await until(async () => {
      const rev = (await thread(threadId)).rev;
      const r = await h.dispatch(
        "thread.update",
        { threadId, title: "My name for it" },
        { expectRev: rev },
      );
      return r.ok;
    });
    call.release();

    await until(logged(`title for ${threadId}: the title changed meanwhile`));
    const t = await thread(threadId);
    expect(t.title).toBe("My name for it");
    expect(t.titleSource).toBe("user");
  });

  it("keep the first-message title when the call times out", async () => {
    const projectId = await start({
      models: { claude: HAIKU },
      titleTimeoutMs: 300,
      claude: {
        permissionModes: MODES,
        turns: [
          {
            steps: [
              { op: "sleep", ms: 10_000 },
              { op: "text", text: "Too late" },
            ],
          },
        ],
      },
    });
    const { threadId } = await h.thread(projectId, "claude", MESSAGE);

    await until(logged(`title for ${threadId}: timed out`));
    const t = await thread(threadId);
    expect(t.title).toBe(FIRST_LINE);
    expect(t.titleSource).toBe("firstMessage");
  });

  it("skip the call while paid turns are paused by a spending limit", async () => {
    // The thread runs on claude (a subscription); titles are written by codex (an API key).
    const projectId = await start({
      models: { claude: HAIKU },
      claude: { turns: [{ steps: [{ op: "text", text: "ok" }] }] },
      codex: { permissionModes: MODES, turns: [{ steps: [{ op: "text", text: "Paid title" }] }] },
    });
    await h.ok(
      "settings.update",
      { patch: { titles: { provider: "codex", model: "fake-model" } } },
      { expectRev: await h.rev("settings") },
    );
    await h.ok(
      "limits.set",
      { budgets: [{ scope: "daily", limitUsd: 0 }] },
      { expectRev: await h.rev("settings") },
    );
    await until(async () => {
      const snap = (await h.engine.snapshot("usage")).snapshot as {
        budgets: { state: string }[];
      };
      return snap.budgets[0]?.state === "reached";
    });

    const { threadId } = await h.thread(projectId, "claude", MESSAGE);

    await until(logged(`title for ${threadId}: skipped: paid turns are paused`));
    expect((await thread(threadId)).title).toBe(FIRST_LINE);
    expect(existsSync(join(h.dataDir, "titles"))).toBe(false);
  });

  it("are written by Luna for a Claude thread when Codex is ready too", async () => {
    const projectId = await start({
      models: { claude: HAIKU, codex: LUNA },
      claude: { permissionModes: MODES, turns: [{ steps: [{ op: "text", text: "ok" }] }] },
      codex: { permissionModes: MODES, turns: [{ steps: [{ op: "text", text: "Luna title" }] }] },
    });
    const { threadId } = await h.thread(projectId, "claude", MESSAGE);
    await until(async () => (await thread(threadId)).title === "Luna title");
    const call = h.opened.find((c) => c.options.cwd.startsWith(join(h.dataDir, "titles")));
    expect([call?.provider, call?.options.model]).toEqual(["codex", "gpt-6-luna"]);
  });

  it("stay as the user left them when settings were saved before automatic was", async () => {
    const projectId = await start({
      models: { claude: HAIKU, codex: LUNA },
      claude: { permissionModes: MODES, turns: [{ steps: [{ op: "text", text: "Haiku title" }] }] },
      codex: { permissionModes: MODES, turns: [{ steps: [{ op: "text", text: "Luna title" }] }] },
    });
    const save = async (titles: Partial<TitleSettings>) =>
      h.ok("settings.update", { patch: { titles } }, { expectRev: await h.rev("settings") });
    const scratch = join(h.dataDir, "titles");

    // Off, with the null model every older save carries: automatic never turns it back on.
    await save({ enabled: false });
    const off = await h.thread(projectId, "claude", MESSAGE);
    // Its turn is over, so whether to write a title was asked while they were off.
    await until(async () => {
      const row = await h.engine.store.get<{ doc: string }>("SELECT doc FROM turns WHERE id = ?", [
        off.turnId ?? "",
      ]);
      return row && (JSON.parse(row.doc) as Turn).status === "completed";
    });
    await until(() => h.features.titles?.activeWork?.() === 0);
    // A model the user picked: Luna being ready doesn't replace it.
    await save({ enabled: true, provider: "claude", model: "haiku" });
    const own = await h.thread(projectId, "claude", MESSAGE);
    await until(async () => (await thread(own.threadId)).title === "Haiku title");

    expect((await thread(off.threadId)).title).toBe(FIRST_LINE);
    const calls = h.opened.filter((c) => c.options.cwd.startsWith(scratch));
    expect(calls.map((c) => c.provider)).toEqual(["claude"]);
  });

  it("default to on with an automatic model, and closing the window quits", async () => {
    h = await FeatureHarness.start();
    const { settings } = (await h.engine.snapshot("settings")).snapshot as { settings: Settings };
    expect(settings.titles).toEqual(DEFAULT_TITLE_SETTINGS);
    expect(DEFAULT_TITLE_SETTINGS).toEqual({ enabled: true, provider: null, model: null });
    expect(settings.window?.onClose).toBe("quit");
    expect(DEFAULT_WINDOW_CLOSE).toBe("quit");
  });
});

describe("cleanTitle", () => {
  it("keeps one short line without quotes, labels or end punctuation", () => {
    expect(cleanTitle('\n  Title: "Fix the flaky login test."  \nextra')).toBe(
      "Fix the flaky login test",
    );
    expect(cleanTitle("one two three four five six seven eight nine")).toBe(
      "one two three four five six seven",
    );
    expect(cleanTitle("  \n ")).toBeNull();
  });

  it("cuts a long answer at a word boundary, never ending on and, to or the", () => {
    // QA: Haiku's nine words were cut to "Starting Codex sub-agent to read README.md and".
    expect(cleanTitle("Starting Codex sub-agent to read README.md and report its title line")).toBe(
      "Starting Codex sub-agent to read README.md",
    );
    expect(cleanTitle("Refactor the parser for speed and the docs too")).toBe(
      "Refactor the parser for speed",
    );
    // 80 characters reach "the": cut before "whole", then the dangling "the" goes.
    const long = `Rename ${"x".repeat(60)} across the whole codebase`;
    expect(cleanTitle(long)).toBe(`Rename ${"x".repeat(60)} across`);
    expect(cleanTitle("Fix sign in")).toBe("Fix sign in");
  });
});

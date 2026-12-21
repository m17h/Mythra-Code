// Chats over `/mcp` (decisions/0010, PLAN M3.27): an agent in a chat is told it's in a chat, is
// offered no project tool and is refused one it calls anyway, and still delegates: a shared child
// works in the chat's own folder, and a worktree is refused with a reason (a chat has no Git).
import type { FakeScript } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import { PROJECT_ONLY } from "./descriptions.ts";
import { BINDING, call, McpFixture, until } from "./testing.ts";

const blocking: FakeScript = {
  turns: [{ steps: [{ op: "waitSteer" }, { op: "end", status: "completed" }] }],
};
const quickChild: FakeScript = {
  turns: [
    {
      steps: [
        { op: "text", text: "the offsite fits in two days" },
        { op: "end", status: "completed" },
      ],
    },
  ],
};

let f: McpFixture | null = null;
afterEach(async () => {
  await f?.close();
  f = null;
});

describe("/mcp in a chat", () => {
  it("offers no project tool, refuses one called anyway, and delegates into the chat's folder", async () => {
    f = await McpFixture.start({ parent: blocking, child: quickChild });
    const fx = f;
    const before = fx.parentServers.length;
    const chat = await fx.ok<{ threadId: string }>("chat.create", {
      binding: BINDING,
      message: { text: "Plan a team offsite" },
    });
    await until(async () =>
      (await fx.thread(chat.threadId)).turns.find((t) => t.status === "running"),
    );
    const agent = await fx.client(await until(() => fx.parentServers[before]));
    expect(fx.parentInstructions[0]?.join("\n")).toContain("This is a chat");

    const tools = (await agent.listTools()).tools.map((t) => t.name);
    for (const name of PROJECT_ONLY) expect(tools, name).not.toContain(name);
    for (const name of ["mythra_delegate", "mythra_report", "mythra_show"]) {
      expect(tools).toContain(name);
    }
    // Hidden isn't enough: an agent that knows the name is refused with the chat's reason.
    for (const [name, args] of [
      ["mythra_run_start", {}],
      ["mythra_checks_run", { which: "candidate" }],
      ["mythra_thread_launch", { title: "x", task: "y" }],
    ] as const) {
      const r = await call<{ code: string; message: string }>(agent, name, args);
      expect(r.isError, name).toBe(true);
      expect(r.body.code, name).toBe("refused");
      expect(r.body.message, name).toMatch(/chat/);
    }

    const tree = await call<{ code: string; message: string }>(agent, "mythra_delegate", {
      task: "Draft an agenda",
      target: { providerId: "claude" },
      isolation: "worktree",
    });
    expect(tree.isError).toBe(true);
    expect(tree.body).toMatchObject({ code: "isolation_unavailable" });
    expect(tree.body.message).toMatch(/chat/);

    const d = await call<{ childThreadId: string; status: string }>(agent, "mythra_delegate", {
      task: "How long should the offsite be?",
      target: { providerId: "claude" },
      isolation: "shared",
      mode: "wait",
    });
    expect(d.isError).toBe(false);
    expect(d.body.status).toBe("completed");
    const folder = (await fx.thread(chat.threadId)).checkout?.path;
    expect(folder).toBeTruthy();
    expect((await fx.thread(d.body.childThreadId)).checkout?.path).toBe(folder);
    // The child is in the chat too, so it gets the same instructions and the same tools.
    expect(fx.childInstructions[0]?.join("\n")).toContain("This is a chat");
    const child = await fx.client(await until(() => fx.childServers[0]));
    const childTools = (await child.listTools()).tools.map((t) => t.name);
    for (const name of PROJECT_ONLY) expect(childTools, name).not.toContain(name);
  });
});

// @ file mentions (decisions/0010, PLAN M3.29): `files.search` on a real engine. A Git checkout lists
// what Git's ignore rules allow; neither Git nor the walk of a plain folder ever offers a file whose
// real path is outside the folder, through a junction or a link (GIT-025); a new chat can't list the
// chats folder, which holds every chat's own folder.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { FileSearchResult, Project } from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { BINDING, Harness, principal, until } from "../engine/testing/harness.ts";
import { rankEntries, rankFiles } from "./rank.ts";

const answer = {
  steps: [{ op: "text", text: "ok" } as const, { op: "end", status: "completed" } as const],
};

let h: Harness | null = null;
const temps: string[] = [];
afterEach(async () => {
  const x = h;
  h = null;
  try {
    await x?.close();
  } finally {
    for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true, maxRetries: 5 });
  }
});

function write(root: string, files: Record<string, string>) {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
}

/** A folder outside the project holding a secret, linked into the project two ways. */
function linkOutside(project: string): void {
  const outside = mkdtempSync(join(tmpdir(), "mythra-outside-"));
  temps.push(outside);
  write(outside, { "secret.txt": "token\n" });
  // A junction needs no privileges on Windows; elsewhere it's a directory symlink.
  symlinkSync(outside, join(project, "jn"), "junction");
  try {
    symlinkSync(join(outside, "secret.txt"), join(project, "secret-link.txt"), "file");
  } catch {
    // Windows without Developer Mode can't make file links; the junction still proves the point.
  }
}

async function search(x: Harness, params: Record<string, unknown>): Promise<string[]> {
  const r = await x.engine.dispatch(principal(), { method: "files.search", params });
  if (!r.ok) throw new Error(`files.search: ${r.error.message} (${JSON.stringify(r.error.data)})`);
  return (r.result as FileSearchResult).files.map((f) => f.path);
}

describe("files.search", () => {
  it("lists what Git's ignore rules allow, and nothing a link leads to outside the checkout", async () => {
    h = await Harness.start({ turns: [] }, { git: true });
    const x = h;
    const git = (...args: string[]) => execFileSync("git", args, { cwd: x.projectDir });
    write(x.projectDir, {
      ".gitignore": "dist/\n.env\n",
      "src/app.ts": "export {};\n",
      "old.txt": "gone soon\n",
    });
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "files");
    unlinkSync(join(x.projectDir, "old.txt"));
    write(x.projectDir, { "notes/todo.md": "untracked\n", "dist/bundle.js": "x", ".env": "A=1" });
    linkOutside(x.projectDir);
    const projectId = await x.project();
    const { threadId } = await x.newThread(projectId);

    const all = await search(x, { threadId, query: "" });
    expect(all.sort()).toEqual([".gitignore", "README.md", "notes/todo.md", "src/app.ts"]);
    // Git itself lists `jn/secret.txt` through the junction (GIT-025): the real path stops it.
    expect(await search(x, { threadId, query: "secret" })).toEqual([]);
    // A new thread starts in a new worktree from HEAD: only the tracked files are offered.
    expect(await search(x, { projectId, query: "" })).toEqual([
      ".gitignore",
      "README.md",
      "src/app.ts",
    ]);
  });

  it("walks a folder that isn't Git without following links or entering dependency folders", async () => {
    h = await Harness.start({ turns: [] });
    const x = h;
    write(x.projectDir, {
      "docs/plan.md": "plan\n",
      "node_modules/lib/index.js": "x",
      ".git/config": "x",
    });
    linkOutside(x.projectDir);
    const projectId = await x.project();
    const { threadId } = await x.newThread(projectId);
    expect((await search(x, { threadId, query: "" })).sort()).toEqual([
      "docs/plan.md",
      "notes.txt",
    ]);
  });

  it("lists a chat's own folder, and refuses the chats folder that holds them all", async () => {
    h = await Harness.start({ turns: [answer, answer] });
    const x = h;
    const chat = () =>
      x.ok<{ projectId: string; threadId: string }>("chat.create", {
        binding: BINDING,
        message: { text: "hi" },
      });
    const a = await chat();
    const b = await chat();
    // Let both turns end first: a running session holds its folder open.
    for (const { threadId } of [a, b])
      await until(async () =>
        (await x.thread(threadId)).turns.some((t) => t.status === "completed"),
      );
    const folder = async (threadId: string) => (await x.thread(threadId)).checkout?.path ?? "";
    write(await folder(a.threadId), { "a.md": "mine\n" });
    write(await folder(b.threadId), { "b.md": "theirs\n" });

    expect(await search(x, { threadId: a.threadId, query: "" })).toEqual(["a.md"]);
    const { projects } = await x.snapshot<{ projects: Project[] }>("projects");
    const chats = projects.find((p) => p.builtin === "chats");
    const r = await x.engine.dispatch(principal(), {
      method: "files.search",
      params: { projectId: chats?.id, query: "" },
    });
    expect(r.ok ? "listed" : r.error.data).toMatchObject({
      code: "INVALID_STATE",
      details: { state: "chats" },
    });
  });

  it("ranks the file you named before paths that merely contain the letters", () => {
    const entries = rankEntries([
      "sandbox/notes.md",
      "apps/web/src/inbox/Inbox.tsx",
      "apps/web/src/composer/BoxKeys.ts",
      "apps/web/src/composer/Box.tsx",
      "docs/b-o-x.txt",
      "README.md",
    ]);
    const order = (q: string) => rankFiles(entries, q).map((e) => e.path);
    expect(order("box")).toEqual([
      "apps/web/src/composer/Box.tsx",
      "apps/web/src/composer/BoxKeys.ts",
      "apps/web/src/inbox/Inbox.tsx",
      "sandbox/notes.md",
      "docs/b-o-x.txt",
    ]);
    expect(order("composer/box")[0]).toBe("apps/web/src/composer/Box.tsx");
    expect(order("")[0]).toBe("README.md");
  });
});

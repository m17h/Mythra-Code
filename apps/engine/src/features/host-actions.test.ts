// host.openUrl and host.openInEditor (protocol.md §4.3): only http(s) opens, only paths inside a
// known project or checkout open (links and junctions resolved first), and the program always gets
// its arguments as a list, never a command line. A fake launcher records what would start.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { Launch } from "./host-open.ts";
import { FeatureHarness } from "./test-harness.ts";

let h: FeatureHarness;
let launched: Launch[];
afterEach(async () => {
  await h?.close();
});

async function start(): Promise<string> {
  launched = [];
  h = await FeatureHarness.start({
    launcher: async (l) => {
      launched.push(l);
    },
  });
  return h.project();
}

async function refusal(method: "host.openUrl" | "host.openInEditor", args: unknown) {
  const r = await h.dispatch(method, args);
  if (r.ok) throw new Error(`${method} opened ${JSON.stringify(args)}`);
  return r.error.data.code;
}

/** An editor at an absolute path, so the test doesn't depend on what's on PATH. */
async function useEditor(name: string): Promise<string> {
  const editor = join(h.root, "bin", name);
  mkdirSync(join(h.root, "bin"), { recursive: true });
  writeFileSync(editor, "");
  await h.ok(
    "settings.update",
    { patch: { editor: { command: editor } } },
    { expectRev: await h.rev("settings") },
  );
  return editor;
}

it("opens only plain http and https links, as one argument", async () => {
  await start();
  for (const url of ["file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "ftp://x/y"]) {
    expect(await refusal("host.openUrl", { url })).toBe("INVALID_PARAMS");
  }
  expect(launched).toEqual([]);

  const url = "https://example.com/a?b=1,2&c=3#d";
  await h.ok("host.openUrl", { url });
  expect(launched).toHaveLength(1);
  const [l] = launched as [Launch];
  expect(l.args.at(-1)).toBe(url);
  expect(l.file).not.toMatch(/cmd\.exe$|powershell|(^|[\\/])sh$/i);
});

it("refuses a path outside every project, also through a junction or symlink", async () => {
  await start();
  await useEditor(process.platform === "win32" ? "fake-editor.exe" : "fake-editor");
  const outside = join(h.root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "no\n");
  symlinkSync(
    outside,
    join(h.projectDir, "link"),
    process.platform === "win32" ? "junction" : "dir",
  );

  expect(await refusal("host.openInEditor", { path: join(outside, "secret.txt") })).toBe(
    "INVALID_PARAMS",
  );
  expect(
    await refusal("host.openInEditor", { path: join(h.projectDir, "link", "secret.txt") }),
  ).toBe("INVALID_PARAMS");
  expect(
    await refusal("host.openInEditor", { path: join(h.projectDir, "..", "outside", "secret.txt") }),
  ).toBe("INVALID_PARAMS");
  // A relative path needs its checkout.
  expect(await refusal("host.openInEditor", { path: "notes.txt" })).toBe("INVALID_PARAMS");
  expect(launched).toEqual([]);
});

it("starts the editor with the resolved path as an argument, and a position for VS Code", async () => {
  const projectId = await start();
  const plain = await useEditor(process.platform === "win32" ? "fake-editor.exe" : "fake-editor");
  const file = join(h.projectDir, "notes.txt");
  await h.ok("host.openInEditor", { path: file, line: 3, column: 2 });
  expect(launched).toHaveLength(1);
  expect(launched[0]?.file).toBe(plain);
  expect(launched[0]?.args).toHaveLength(1);
  expect(launched[0]?.args[0]?.toLowerCase()).toBe(file.toLowerCase());

  // Relative to the thread's checkout; `..` can't leave it.
  writeFileSync(join(h.root, "outside.txt"), "no\n");
  const code = await useEditor(process.platform === "win32" ? "code.exe" : "code");
  const { threadId } = await h.thread(projectId);
  const row = await h.engine.store.get<{ checkout_id: string }>(
    "SELECT checkout_id FROM threads WHERE id = ?",
    [threadId],
  );
  const checkoutId = row?.checkout_id;
  await h.ok("host.openInEditor", { path: "notes.txt", line: 7, checkoutId });
  expect(launched[1]?.file).toBe(code);
  expect(launched[1]?.args[0]).toBe("-g");
  expect(launched[1]?.args[1]?.toLowerCase()).toBe(`${file}:7`.toLowerCase());
  expect(await refusal("host.openInEditor", { path: "../outside.txt", checkoutId })).toBe(
    "INVALID_PARAMS",
  );
  expect(launched).toHaveLength(2);
});

// The UI dev harness's Land scenes (M4.8). acme-web gets a GitHub URL that Git rewrites to a local
// bare repository in the run folder, so pushes never leave this PC, and gh is the fake in
// fake-gh.ts. Kept attempts: one landed (worktree and branch cleaned up), one stopped on a
// conflict with main, one with its pull request open, and one ready to land; and one in
// billing-api, which has no remote, ready to merge only, while the user has changes of their own there: one in
// the file it changes too, one elsewhere.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { askFirst, editTurn, finish, land, ok, run, type Scene, type Slots } from "./seed-kit.ts";

const GITHUB = "https://github.com/acme/web.git";

interface LandScene extends Scene {
  /** billing-api: no remote, so its pull request choice is unavailable, with the reason. */
  api: { projectId: string; dir: string };
}

export async function seedLand(s: LandScene): Promise<void> {
  const git = (...args: string[]) => run(s.dir, args);
  const bare = join(dirname(dirname(s.dir)), "remotes", "acme-web.git");
  mkdirSync(dirname(bare), { recursive: true });
  run(dirname(bare), ["init", "-q", "--bare", "-b", "main", bare]);
  git("remote", "add", "origin", GITHUB);
  git("config", `url.${bare.replaceAll("\\", "/")}.insteadOf`, GITHUB);
  git("push", "-q", "-u", "origin", "main");

  const landed = await kept(s, "claude", "Tighten the header spacing", {
    "src/components/Header.tsx":
      'export function Header() {\n  return <header className="header header--compact">Acme</header>;\n}\n',
  });
  await land(s, landed, "merge");

  const conflict = await kept(s, "codex", "Rename the theme modes", {
    "src/theme.ts":
      'export type Mode = "day" | "night" | "auto";\n\nexport let mode: Mode = "auto";\n',
  });
  writeFileSync(
    join(s.dir, "src/theme.ts"),
    'export type Mode = "light" | "dark" | "system" | "contrast";\n\nexport let mode: Mode = "system";\n',
  );
  git("commit", "-q", "-am", "Add a high-contrast mode");
  git("push", "-q", "origin", "main");
  await land(s, conflict, "merge");

  const pr = await kept(s, "claude", "Show the build number in the footer", {
    "src/components/Footer.tsx":
      "export function Footer({ build }: { build: string }) {\n  return <footer>Build {build}</footer>;\n}\n",
  });
  await land(s, pr, "pr");

  await kept({ ...s, ...s.api }, "claude", "Validate invoice quantities", {
    "src/invoice.ts":
      "export interface Invoice {\n  id: string;\n  lines: { unitPrice: number; quantity: number }[];\n}\n\nexport const validQuantity = (q: number) => Number.isInteger(q) && q > 0;\n",
  });

  writeFileSync(
    join(s.api.dir, "src/invoice.ts"),
    "export interface Invoice {\n  id: string;\n  currency: string;\n  lines: { unitPrice: number; quantity: number }[];\n}\n",
  );
  writeFileSync(
    join(s.api.dir, "README.md"),
    "# billing-api\n\nInvoices, payments, refunds and customers.\n",
  );

  await kept(s, "codex", "Add a sign-out button", {
    "src/components/SignOut.tsx":
      'export function SignOut() {\n  return <button type="button">Sign out</button>;\n}\n',
    "src/components/Header.tsx":
      'import { SignOut } from "./SignOut";\n\nexport function Header() {\n  return (\n    <header className="header header--compact">\n      Acme <SignOut />\n    </header>\n  );\n}\n',
  });
}

/** A worktree attempt whose agent edits `files`, kept. */
async function kept(
  s: Scene,
  provider: keyof Slots,
  title: string,
  files: Record<string, string>,
): Promise<string> {
  const { slot } = s.slots[provider];
  const opened = slot.next({ turns: [editTurn(title, files)] });
  const { threadId } = await ok<{ threadId: string }>(s.e, "thread.create", {
    projectId: s.projectId,
    title,
    binding: askFirst(s, provider),
    checkout: { kind: "newWorktree" },
    message: { text: `${title}. Keep the change small.` },
  });
  await opened;
  await finish(s, threadId, title, files);
  return threadId;
}

// The UI dev harness's Land scenes (M4.8). acme-web is acme/web on the stand-in GitHub (fake-github.ts),
// so nothing ever leaves this PC, and Mythra is signed in to it. Kept attempts: one landed (worktree and
// branch cleaned up), one stopped on a conflict with main, one with its pull request open, ready to be
// merged, and one ready to land, after which main can be pushed; and one in billing-api, which has no
// remote: it can be merged only, until the project is published.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FakeGitHub } from "./fake-github.ts";
import { askFirst, editTurn, finish, land, ok, run, type Scene, type Slots } from "./seed-kit.ts";

interface LandScene extends Scene {
  /** billing-api: no remote, so its pull request choice is unavailable, with the reason. */
  api: { projectId: string; dir: string };
  github: FakeGitHub;
}

export async function seedLand(s: LandScene): Promise<void> {
  const git = (...args: string[]) => run(s.dir, args);
  const bare = await s.github.addRepo("acme/web", { description: "The website" });
  // The seeder has no sign-in of its own, so it pushes to the folder behind the address.
  const push = () => git("push", "-q", bare, "main");
  push();
  git("remote", "add", "origin", `${s.github.site.web}/acme/web.git`);
  git("config", "branch.main.remote", "origin");
  git("config", "branch.main.merge", "refs/heads/main");
  await others(s);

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
  push();
  await land(s, conflict, "merge");

  const signedIn = s.github.tokens.length > 0;
  const pr = await kept(s, "claude", "Show the build number in the footer", {
    "src/components/Footer.tsx":
      "export function Footer({ build }: { build: string }) {\n  return <footer>Build {build}</footer>;\n}\n",
  });
  if (signedIn) await land(s, pr, "pr");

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

/** Repositories of the account's that aren't projects here, to clone. */
async function others(s: LandScene): Promise<void> {
  const list = [
    ["acme/design-tokens", "Colours, type and spacing for every Acme app", false],
    ["acme/mobile", "The iOS and Android app", true],
    ["sam-rivera/dotfiles", "Shell, editor and Git settings", false],
    ["sam-rivera/field-notes", "Notes from the field, as Markdown", true],
  ] as const;
  for (const [name, description, isPrivate] of list) {
    const bare = await s.github.addRepo(name, { description, private: isPrivate });
    run(s.dir, ["push", "-q", bare, "main"]);
  }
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

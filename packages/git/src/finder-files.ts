// Finder leaves a `.DS_Store` in every folder it shows, worktrees included. Few projects ignore it, so
// it would count as a change an agent made, and be kept. Git takes one ignore file of the user's from
// outside a repository, so on macOS Mythra's own commands get a copy of that one which names Finder's
// file too. Nothing of the user's changes, and a pattern of theirs (`!.DS_Store`) still wins.
// quirk: PLATFORM-106
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

/** The commands that ask which files are ignored. */
export const ASKS_IGNORED: ReadonlySet<string> = new Set([
  "add",
  "check-ignore",
  "grep",
  "ls-files",
  "status",
]);

/** What `core.excludesFile` says in a folder, "" when it isn't set. */
type Configured = (cwd: string) => Promise<string>;

export class FinderFiles {
  readonly #dir: string;
  readonly #env: Record<string, string | undefined>;
  readonly #configured: Configured;
  /** By folder: the user's own ignore file there. */
  readonly #sources = new Map<string, string>();
  /** By the user's file: what it looked like when it was copied. */
  readonly #copied = new Map<string, string>();

  constructor(env: Record<string, string | undefined>, configured: Configured, dir = tmpdir()) {
    this.#env = env;
    this.#configured = configured;
    this.#dir = path.join(dir, "mythra-git-ignore");
  }

  /** The arguments that go in front of a command run in `cwd`. */
  async args(cwd: string): Promise<string[]> {
    const source = await this.#source(cwd);
    const name = createHash("sha256").update(source).digest("hex").slice(0, 16);
    const copy = path.join(this.#dir, name);
    const now = await stat(source).then(
      (s) => `${s.mtimeMs} ${s.size}`,
      () => "none",
    );
    if (this.#copied.get(source) !== now || !existsSync(copy)) {
      const theirs = now === "none" ? "" : await readFile(source, "utf8");
      await mkdir(this.#dir, { recursive: true, mode: 0o700 });
      // Under another name first: a command running now never reads half of it.
      const part = `${copy}-${randomUUID()}`;
      await writeFile(part, `.DS_Store\n${theirs}`);
      await rename(part, copy);
      this.#copied.set(source, now);
    }
    return ["-c", `core.excludesFile=${copy}`];
  }

  async #source(cwd: string): Promise<string> {
    const known = this.#sources.get(cwd);
    if (known !== undefined) return known;
    const config = this.#env.XDG_CONFIG_HOME || path.join(this.#env.HOME ?? homedir(), ".config");
    // Git reads a relative one from the checkout, not from where the engine runs.
    const own = await this.#configured(cwd);
    const source = own ? path.resolve(cwd, own) : path.join(config, "git", "ignore");
    this.#sources.set(cwd, source);
    return source;
  }
}

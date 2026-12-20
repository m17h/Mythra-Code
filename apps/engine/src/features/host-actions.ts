// Host actions (protocol.md §4.3): `host.openUrl` and `host.openInEditor`. The engine runs on the
// host, so it opens things there. `prepare` checks the request and resolves what to start (read-only,
// outside the global lane); `command` starts it. A path opens only when its real path, every link
// and junction resolved, lies inside a known project or checkout.
import { stat } from "node:fs/promises";
import path from "node:path";
import type { engine } from "@mythra/core";
import type { Checkout, Project, Settings } from "@mythra/protocol";
import { type Attached, EngineError, parseAll } from "./base.ts";
import {
  defaultLaunch,
  editorLaunch,
  type HostPlatform,
  type Launch,
  type Launcher,
  urlLaunch,
  urlProblem,
} from "./host-open.ts";

type Call = Omit<engine.CommandCall, "prepared">;

const refuse = (message: string) => new EngineError("INVALID_PARAMS", message);

interface EditorArgs {
  path: string;
  line?: number;
  column?: number;
  checkoutId?: string;
}

export class HostActions {
  readonly #a: Attached;
  readonly #launcher: Launcher;
  readonly #platform: HostPlatform;

  constructor(a: Attached, o: { launcher: Launcher; platform: HostPlatform }) {
    this.#a = a;
    this.#launcher = o.launcher;
    this.#platform = o.platform;
  }

  static handles(method: string): boolean {
    return method === "host.openUrl" || method === "host.openInEditor";
  }

  /** What to start; refuses anything that may not open. */
  async prepare(call: Call): Promise<Launch> {
    if (call.method === "host.openUrl") {
      const { url } = call.args as { url: string };
      const problem = urlProblem(url);
      if (problem) throw refuse(problem);
      return urlLaunch(url, this.#platform);
    }
    return this.#editor(call.args as EditorArgs);
  }

  async command(call: engine.CommandCall): Promise<Record<string, never>> {
    const launch = call.prepared as Launch | undefined;
    if (!launch) throw new EngineError("INTERNAL", `${call.method} wasn't prepared`);
    try {
      await this.#launcher(launch);
    } catch (err) {
      throw new EngineError("INVALID_STATE", `couldn't start ${launch.file}`, {
        cause: err,
        details: { state: "launchFailed" },
      });
    }
    return {};
  }

  async #editor(a: EditorArgs): Promise<Launch> {
    if (/[\p{Cc}"]/u.test(a.path)) throw refuse("the path contains a quote or control character");
    const lib = this.#platform.platform === "win32" ? path.win32 : path.posix;
    const roots = await this.#roots();
    let raw = a.path;
    if (!lib.isAbsolute(raw)) {
      const base = a.checkoutId ? roots.checkouts.get(a.checkoutId) : undefined;
      if (!base) throw refuse("a relative path needs the checkout it's in");
      raw = lib.resolve(base, raw);
    }
    const git = this.#a.host.ports.git;
    // quirk: PLATFORM-010
    // realPath refuses network and device paths from the text, and checks each link's target
    // before following it, so a junction to a share is refused rather than resolved.
    const real = await git.realPath(raw).catch((err: unknown) => {
      throw new EngineError("INVALID_PARAMS", `can't open ${a.path}`, { cause: err });
    });
    const known = await Promise.all([...roots.all].map((r) => git.realPath(r).catch(() => null)));
    const win = this.#platform.platform === "win32";
    if (!known.some((root) => root !== null && inside(lib, root, real, win))) {
      throw refuse(`${a.path} isn't inside a project or checkout Mythra knows`);
    }
    const dir = (await stat(real)).isDirectory();
    const target = { path: real, dir, line: a.line, column: a.column };
    const settings = await this.#settings();
    const launch =
      (await editorLaunch(target, settings?.editor.command, this.#platform)) ??
      defaultLaunch(target, this.#platform);
    if (!launch) throw refuse("no editor found to open it; choose one in Settings");
    return launch;
  }

  /** Every live project folder and checkout path; checkouts by id for relative paths. */
  async #roots(): Promise<{ all: Set<string>; checkouts: Map<string, string> }> {
    const { results } = await this.#a.store.read([
      { sql: "SELECT doc FROM projects WHERE state != 'removed'", params: [] },
      { sql: "SELECT doc FROM checkouts", params: [] },
    ]);
    const projects = parseAll<Project>(results[0] ?? []);
    const live = new Map(projects.map((p) => [p.id, p.path]));
    const all = new Set(live.values());
    const checkouts = new Map<string, string>();
    for (const c of parseAll<Checkout>(results[1] ?? [])) {
      const projectPath = live.get(c.projectId);
      if (projectPath === undefined || c.removedAt) continue;
      const at = c.kind === "conversationOnly" || c.path === "" ? projectPath : c.path;
      checkouts.set(c.id, at);
      all.add(at);
    }
    return { all, checkouts };
  }

  async #settings(): Promise<Settings | null> {
    const row = await this.#a.store.get<{ doc: string }>("SELECT doc FROM settings WHERE id = 1");
    return row ? (JSON.parse(row.doc) as Settings) : null;
  }
}

/** `target` is `root` or below it; Windows paths compare without case. */
function inside(lib: typeof path.posix, root: string, target: string, win: boolean): boolean {
  const rel = win
    ? lib.relative(root.toLowerCase(), target.toLowerCase())
    : lib.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${lib.sep}`) && !lib.isAbsolute(rel));
}

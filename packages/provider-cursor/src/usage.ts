// Cursor's plan usage (U7, decisions/0025). Cursor gives it to individuals nowhere but on the CLI's own
// `/usage` screen, so Mythra opens the CLI in a hidden terminal, runs that command, reads the screen and
// closes it. No prompt reaches a model, and the saved sign-in is Cursor's to read, never Mythra's. What
// isn't exactly the screen expected ends the read without a value.
// quirk: CURSOR-034
import { mkdir, rm } from "node:fs/promises";
import { win32 } from "node:path";
import {
  buildProviderEnv,
  type DetectContext,
  envValue,
  type HiddenTerminal,
  type LimitsReport,
  type ProcessLauncher,
  ProviderError,
  type ProviderLimitsSource,
} from "@mythra/provider-kit";
import { cursorEnv, cursorHome, refreshConfigCopy } from "./home.ts";
import { awaitsPrompt, blockedBy, offersUsage, usageAnswer } from "./usage-screen.ts";

/** A read starts a whole program, so a sign-in gets one at most this often. */
const MIN_READ_MS = 5 * 60_000;
/** The whole read. It takes about three seconds; the first after an update waits for the virus scanner. */
const LIMIT_MS = 30_000;
/** Wide enough for the screen's full layout, high enough that nothing scrolls away. */
const SIZE = { cols: 120, rows: 40 };

export interface CursorUsageOptions {
  /** Mythra's Cursor folder; the read gets one of its own in it. */
  root: string;
  /** The user's own Cursor config folder, for the settings copy. */
  userDir: string;
  /** The CLI and its arguments up to the command. Throws when Cursor must not be started. */
  command(launcher: ProcessLauncher): Promise<{ file: string; args: readonly string[] }>;
  limitMs?: number;
}

/**
 * Windows only. The program gets an empty home folder, or it would start the MCP servers and hooks the
 * user has in their own. On macOS the login keychain, which holds the sign-in, is looked for in that home
 * too, and what gives it back isn't tried to the end yet (CURSOR-034); on Linux the sign-in is a file there.
 */
export function cursorUsage(o: CursorUsageOptions): ProviderLimitsSource {
  const platform = "win32";
  const root = win32.join(o.root, "usage");
  const home = cursorHome(root, platform);
  const user = win32.join(root, "home");
  // What the CLI leaves (a chat's folder, its skills, that the empty folder is trusted) goes with it.
  const clear = () =>
    rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});

  return {
    minReadMs: MIN_READ_MS,
    subscribe: () => () => {},
    async read(ctx) {
      if (!ctx.terminal) return null;
      const { file, args } = await o.command(ctx.launcher);
      const limit = AbortSignal.timeout(o.limitMs ?? LIMIT_MS);
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, limit]) : limit;
      await clear();
      await mkdir(user, { recursive: true });
      refreshConfigCopy(o.userDir, home, platform);
      const terminal = await ctx.terminal({
        file,
        // The folder is Mythra's own and empty, so there is nothing in it to be asked about.
        args: [...args, "--trust", "--disable-auto-update"],
        cwd: home.catalog,
        env: usageEnv(ctx, home, user),
        ...SIZE,
      });
      try {
        return await readUsage(terminal, signal);
      } finally {
        await terminal.close();
        await clear();
      }
    },
  };
}

function usageEnv(ctx: DetectContext, home: ReturnType<typeof cursorHome>, user: string) {
  const env = cursorEnv(buildProviderEnv({ parent: ctx.env, platform: "win32" }), home, "win32");
  for (const name of Object.keys(env)) {
    if (/^(path|home|homedrive|homepath|userprofile)$/i.test(name)) delete env[name];
  }
  // The account's plugins come with their own MCP servers, which would start with the program. Without
  // Git it can't fetch them, and without Node's tools it couldn't start one.
  const system = win32.join(envValue(ctx.env, "SYSTEMROOT") ?? "C:\\Windows", "System32");
  env.PATH = system;
  env.USERPROFILE = user;
  env.NO_OPEN_BROWSER = "1";
  return env;
}

async function readUsage(t: HiddenTerminal, signal: AbortSignal): Promise<LimitsReport | null> {
  const wait = async (what: string, test: (lines: string[]) => boolean) => {
    const arrived = await t.until((lines) => test(lines) || blockedBy(lines) !== null, signal);
    const blocked = blockedBy(t.lines());
    // Never the screen itself: it can name the account.
    if (blocked === "signedOut") throw new ProviderError("signedOut", "Cursor is signed out.");
    if (blocked) throw new ProviderError("protocol", "Cursor asked a question as it started.");
    if (!arrived) throw new ProviderError("protocol", `Cursor's screen never showed ${what}.`);
  };
  await wait("its prompt", awaitsPrompt);
  t.type("/usage");
  await wait("the usage command", offersUsage);
  t.type("\r");
  await wait("the plan's usage", (lines) => usageAnswer(lines, new Date()) !== null);
  const answer = usageAnswer(t.lines(), new Date());
  if (answer?.kind === "report") return answer.report;
  if (answer?.kind === "none") return null;
  throw new ProviderError("protocol", "Cursor couldn't load the plan's usage.");
}

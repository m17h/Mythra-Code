// The UI dev harness's sign-ins (U2): what Claude Code's and Cursor's login prints in a terminal, and
// a page for Codex, never a provider's own login and never a browser. Finishing one marks the account's
// folder signed in. They finish by themselves after 2.5 seconds, unless the file `<run>/sign-in` says
// otherwise: `wait` (nobody finishes it), `ask` (the login needs the user) or `fail`.
// A `signed-out` file in the fake home's folder of a provider signs the user's own sign-in out.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DetectContext, SignInSupport } from "@mythra/provider-kit";

export interface DevSignIn {
  /** The run's folder, whose `sign-in` file says how the next one ends. */
  run: string;
  kind: "terminal" | "browser";
  /** The folder of the account the context is for. */
  homeOf(ctx: Pick<DetectContext, "env">): string;
}

const TAKES_MS = 2_500;
const PAGE = "https://claude.com/cai/oauth/authorize?code=true&client_id=dev-harness&state=dev";
const OPENAI_PAGE = "https://auth.openai.com/oauth/authorize?client_id=dev-harness&state=dev";

const LOGIN = `
const { MYTHRA_DEV_SIGN_IN_AS: as, MYTHRA_DEV_SIGN_IN_HOME: home } = process.env;
const say = (s) => process.stdout.write(s + "\\r\\n");
if (as === "ask") say("Couldn't open your browser.");
else say("Opening browser to sign in…");
say("If the browser didn't open, visit: ${PAGE}");
say("");
process.stdout.write("Paste code here if prompted > ");
const { rmSync, writeFileSync } = require("node:fs");
const at = (name) => require("node:path").join(home, name);
if (as === "wait" || as === "ask") setInterval(() => {}, 60_000);
else setTimeout(() => {
  say("");
  if (as === "fail") {
    say("Login failed: the sign-in was refused in the browser.");
    process.exit(1);
  }
  rmSync(at("signed-out"), { force: true });
  writeFileSync(at("signed-in"), "");
  say("Login successful.");
  process.exit(0);
}, ${TAKES_MS});
`;

/** The account in `home` is signed in: `main` says whether it's the user's own, which starts so. */
export function devSignedIn(home: string, main: boolean): boolean {
  return main ? !existsSync(join(home, "signed-out")) : existsSync(join(home, "signed-in"));
}

function markSignedIn(home: string): void {
  rmSync(join(home, "signed-out"), { force: true });
  writeFileSync(join(home, "signed-in"), "");
}

export function devSignIn(o: DevSignIn): SignInSupport {
  const how = () => {
    try {
      return readFileSync(join(o.run, "sign-in"), "utf8").trim();
    } catch {
      return "";
    }
  };
  return {
    prepare: async (ctx) => {
      const home = o.homeOf(ctx);
      const as = how();
      mkdirSync(home, { recursive: true });
      if (o.kind === "terminal") {
        const env = { ...ctx.env, MYTHRA_DEV_SIGN_IN_AS: as, MYTHRA_DEV_SIGN_IN_HOME: home };
        return {
          kind: "terminal",
          file: process.execPath,
          args: ["-e", LOGIN],
          env: Object.fromEntries(
            Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined),
          ),
          needsUser: (text) => text.includes("Couldn't open your browser."),
          explain: (text) =>
            text.includes("Login failed") ? "The sign-in was refused in the browser." : null,
        };
      }
      return {
        kind: "browser",
        run: ({ signal, onUrl }) =>
          new Promise((resolve) => {
            const stopped = { ok: false as const, problem: "It was cancelled." };
            signal.addEventListener("abort", () => resolve(stopped), { once: true });
            onUrl(OPENAI_PAGE);
            if (as === "wait" || as === "ask") return;
            setTimeout(() => {
              if (signal.aborted) return;
              if (as === "fail") {
                return resolve({ ok: false, problem: "The sign-in was refused in the browser." });
              }
              markSignedIn(home);
              resolve({ ok: true });
            }, TAKES_MS);
          }),
      };
    },
  };
}

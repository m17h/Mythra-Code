// The engine harness's extra accounts (M3.38): the fake provider takes more than one sign-in, each
// from a folder named by its own variable, as the real adapters do with CLAUDE_CONFIG_DIR and
// CODEX_HOME. Nothing here signs in for real.
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type {
  BrowserSignIn,
  DetectContext,
  OpenOptions,
  ProviderAdapter,
  SignInSupport,
} from "@mythra/provider-kit";

/** The folder variable of the fake's extra accounts (M3.38); main runs without it. */
export const FAKE_HOME_ENV = "MYTHRA_FAKE_ACCOUNT_HOME";

/**
 * `codex` with extra accounts (M3.38): an account's folder holds a `signed-in` file once the fake
 * login ran, saying who pays (`subscription` or `apiKey`); without it the account is signed out.
 * Sessions on an extra account play `extra`'s script when there is one.
 */
export function withAccounts(
  adapter: ProviderAdapter,
  mainHome: string,
  extra: ProviderAdapter | null,
  signIns: SignInSupport,
): ProviderAdapter {
  const on = (o: OpenOptions) => (extra && o.env[FAKE_HOME_ENV] !== undefined ? extra : adapter);
  return {
    ...adapter,
    open: (o) => on(o).open(o),
    resume: (id, o) => on(o).resume(id, o),
    detect: async (ctx) => {
      const home = ctx.env[FAKE_HOME_ENV];
      if (home === undefined) return adapter.detect(ctx);
      let paid: string;
      try {
        paid = readFileSync(join(home, "signed-in"), "utf8").trim();
      } catch {
        return { status: "signedOut" };
      }
      const label = `Fake ${basename(home)}`;
      return {
        ...(await adapter.detect(ctx)),
        auth: {
          billing: paid === "apiKey" ? "apiKey" : "subscription",
          label,
          fingerprint: `fake:${label}`,
        },
        email: `${basename(home)}@example.invalid`,
      };
    },
    accounts: {
      homeEnv: FAKE_HOME_ENV,
      mainHome: () => mainHome,
      prepare: (home) => {
        mkdirSync(home, { recursive: true });
      },
    },
    signIn: signIns,
  };
}

/** A login the test finishes itself; it waits in the browser until then, and signs nothing in. */
export class FakeSignIn implements SignInSupport {
  /** The environment each login was given. */
  readonly envs: DetectContext["env"][] = [];
  /** How often what held the sign-in before was let go of. */
  letGo = 0;
  #end: (o: { ok: true } | { ok: false; problem: string }) => void = () => {};

  async prepare(ctx: DetectContext): Promise<BrowserSignIn> {
    this.envs.push(ctx.env);
    return {
      kind: "browser",
      run: ({ signal, onUrl }) =>
        new Promise((resolve) => {
          this.#end = resolve;
          signal.addEventListener("abort", () => resolve({ ok: false, problem: "Cancelled." }));
          onUrl("https://sign-in.example.com/start");
        }),
    };
  }

  async renewed(): Promise<void> {
    this.letGo++;
  }

  /** The login ends: signed in, or with why it isn't. */
  finish(problem?: string): void {
    this.#end(problem === undefined ? { ok: true } : { ok: false, problem });
  }
}

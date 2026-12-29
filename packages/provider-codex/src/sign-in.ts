// Signing in to Codex from Mythra (U2): ChatGPT's own browser sign-in, through a `codex app-server`
// of its own in the home that sign-in's threads run from. Not `codex login`: that one deletes the
// sign-in there is before the new one is done, so cancelling it would sign the user out. This one
// keeps it until the new one is saved, opens no browser itself, and says when it's over. Never an
// API-key login (that's the "Who pays" choice), and never a logout.
// quirk: CODEX-084
import {
  type DetectContext,
  type ExitInfo,
  ProviderError,
  type SignInSupport,
} from "@mythra/provider-kit";
import { RpcReplyError } from "./connection.ts";
import type { CodexRuntime, RuntimeProfile } from "./runtime.ts";
import type { CodexSupervisor } from "./supervisor.ts";
import { type JsonObject, str } from "./wire.ts";

type Outcome = { ok: true } | { ok: false; problem: string };

const NOT_FINISHED = "Codex says the sign-in didn't go through.";

/** Why it didn't start. Its sign-in page comes back to a fixed port on this computer. */
function startProblem(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  if (/address (?:already )?in use|port .*in use|os error (?:48|98|10048)/i.test(text)) {
    return "Another Codex sign-in is already waiting on this computer. Close it, then try again.";
  }
  return err instanceof RpcReplyError || err instanceof ProviderError
    ? `Codex couldn't start its sign-in: ${text}`
    : text;
}

async function run(
  rt: CodexRuntime,
  o: { signal: AbortSignal; onUrl(url: string): void },
): Promise<Outcome> {
  let loginId: string | undefined;
  const early: JsonObject[] = [];
  let finish: (r: Outcome) => void = () => {};
  const over = new Promise<Outcome>((r) => {
    finish = r;
  });
  const completed = (p: JsonObject) => {
    // It can end before the reply that names it was read.
    if (loginId === undefined) return void early.push(p);
    if (str(p.loginId) !== undefined && p.loginId !== loginId) return;
    finish(
      p.success === true ? { ok: true } : { ok: false, problem: str(p.error) ?? NOT_FINISHED },
    );
  };
  rt.onLogin = completed;
  rt.onExit((info: ExitInfo) =>
    finish({
      ok: false,
      problem: info.spawnError ?? "Codex stopped before the sign-in was finished.",
    }),
  );
  const stop = () => finish({ ok: false, problem: "Cancelled." });
  o.signal.addEventListener("abort", stop, { once: true });
  try {
    if (o.signal.aborted) return { ok: false, problem: "Cancelled." };
    let reply: JsonObject;
    try {
      reply = await rt.request<JsonObject>("account/login/start", { type: "chatgpt" });
    } catch (err) {
      return { ok: false, problem: startProblem(err) };
    }
    loginId = str(reply.loginId) ?? "";
    const url = str(reply.authUrl);
    if (!url) return { ok: false, problem: "Codex didn't give a page to sign in on." };
    for (const p of early) completed(p);
    if (!o.signal.aborted) o.onUrl(url);
    const outcome = await over;
    // Its page stops waiting at once; the process ends right after either way.
    if (o.signal.aborted && rt.alive) {
      await rt.request("account/login/cancel", { loginId }).catch(() => {});
    }
    return outcome;
  } finally {
    o.signal.removeEventListener("abort", stop);
    rt.onLogin = null;
  }
}

export function codexSignIn(
  supervisor: CodexSupervisor,
  profile: (ctx: DetectContext) => Promise<RuntimeProfile>,
): SignInSupport {
  return {
    async prepare(ctx) {
      const p = await profile(ctx);
      return {
        kind: "browser",
        async run(o) {
          // A process of its own: the ones threads run on never have a sign-in pending.
          const lease = await supervisor.acquire(p, { fresh: true });
          try {
            return await run(lease.runtime, o);
          } finally {
            lease.release();
          }
        },
      };
    },
    async renewed(ctx) {
      const p = await profile(ctx);
      if (p.home) supervisor.retireHome(p.home);
    },
  };
}

// Records the OpenRouter fixture (M3.25): one small turn through the installed `codex app-server`,
// with OpenRouter as the thread's model provider, as Mythra configures it.
//
//   MYTHRA_RECORD=1 node packages/provider-codex/scripts/record-openrouter.ts
//   MYTHRA_RECORD=1 MYTHRA_OPENROUTER_API_KEY=... node .../record-openrouter.ts --live   (paid)
//
// Without --live, Codex talks to a loopback stand-in for OpenRouter's Responses API that asks for one
// command (it prints whether the key's variable reached it) and then answers "done", so the frames
// Codex sends and receives are real while nothing is billed. With --live, the same turn goes to
// OpenRouter on OPENROUTER_FIXTURE_MODEL (default openai/gpt-5-nano). Either way Codex runs with a
// throwaway CODEX_HOME, so no session file or trust entry lands in the user's own home (CODEX-048),
// and the recorder scrubs the key and the home folder. Writes fixtures/openrouter/<scenario>.jsonl
// and, for the stand-in, what Codex sent upstream (tool kinds, header names) beside it.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildProviderEnv,
  createProcessLauncher,
  recorderFromEnv,
  TurnReader,
  turnStreamProblems,
} from "@mythra/provider-kit";
import { createOpenRouterAdapter } from "../src/index.ts";

if (process.env.MYTHRA_RECORD !== "1") {
  console.error("Set MYTHRA_RECORD=1: this starts the installed Codex.");
  process.exit(2);
}
const live = process.argv.includes("--live");
const liveKey = process.env.MYTHRA_OPENROUTER_API_KEY ?? "";
if (live && !liveKey) {
  console.error("--live needs MYTHRA_OPENROUTER_API_KEY (it's never printed or written).");
  process.exit(2);
}
const scenario = live ? "live" : "loopback";
const key = live ? liveKey : `sk-or-v1-decoy-${Date.now().toString(36)}`;
const model = live
  ? (process.env.OPENROUTER_FIXTURE_MODEL ?? "openai/gpt-5-nano")
  : "openai/gpt-5-mini";
const out = fileURLToPath(new URL("../fixtures/openrouter/", import.meta.url));
const root = mkdtempSync(join(process.env.MYTHRA_RECORD_ROOT ?? tmpdir(), "mythra-or-fixture-"));
const recordDir = join(root, "record");
const codexHome = join(root, "codex-home");
const repo = join(root, "repo");
for (const d of [recordDir, codexHome, repo]) mkdirSync(d, { recursive: true });
execFileSync("git", ["init", "-q"], { cwd: repo });

// ── The loopback stand-in for OpenRouter ───────────────────────────────────────────────────────
const upstream: unknown[] = [];
const sse = (events: { type: string }[]) =>
  events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const CATALOG = {
  data: [
    {
      id: model,
      name: "OpenAI: GPT-5 Mini",
      context_length: 400000,
      architecture: { input_modalities: ["text", "image"] },
      pricing: { prompt: "0.00000025", completion: "0.000002", input_cache_read: "0.000000025" },
      supported_parameters: ["tools", "tool_choice", "reasoning", "include_reasoning"],
    },
  ],
};
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => {
    body += c;
  });
  req.on("end", () => {
    const url = req.url ?? "";
    if (req.method === "GET" && url.startsWith("/api/v1/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(CATALOG));
      return;
    }
    const json = JSON.parse(body || "{}") as { input?: { type?: string }[]; tools?: unknown[] };
    // What reached "OpenRouter": header names (values can identify the machine) and tool kinds.
    upstream.push({
      path: url,
      headers: Object.keys(req.headers).sort(),
      bearerIsKey: req.headers.authorization === `Bearer ${key}`,
      tools: (json.tools ?? []).map((t) => {
        const o = t as { type?: string; name?: string; tools?: { name?: string }[] };
        return o.type === "namespace"
          ? `namespace:${o.name}[${(o.tools ?? []).map((x) => x.name).join(",")}]`
          : `${o.type}:${o.name ?? ""}`;
      }),
    });
    const id = `resp_${upstream.length}`;
    const usage = {
      input_tokens: 120,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 12,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 132,
    };
    const answered = (json.input ?? []).some((i) => i.type === "function_call_output");
    const command = 'Write-Output ("KEY=[" + $env:MYTHRA_OPENROUTER_API_KEY + "]")';
    const item = answered
      ? {
          type: "message",
          role: "assistant",
          id: "msg_1",
          content: [{ type: "output_text", text: "done" }],
        }
      : {
          type: "function_call",
          id: "fc_1",
          call_id: "call_1",
          name: "exec_command",
          arguments: JSON.stringify({ cmd: command }),
        };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      sse([
        { type: "response.created", response: { id } } as { type: string },
        { type: "response.output_item.done", output_index: 0, item } as { type: string },
        { type: "response.completed", response: { id, usage } } as { type: string },
      ]),
    );
  });
});
if (!live) await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as { port: number } | null)?.port;
const apiBase = live ? undefined : `http://127.0.0.1:${port}/api/v1`;

const adapter = createOpenRouterAdapter({
  key: async () => ({ key }),
  ...(apiBase ? { apiBase } : {}),
  serverFolder: join(root, "server"),
  supervisorOptions: { idleMs: 0 },
});
const launcher = createProcessLauncher({ helperPath: process.env.MYTHRA_SPAWN_HELPER ?? null });
const env = { ...buildProviderEnv({ parent: process.env }), CODEX_HOME: codexHome };
const ctx = { env, platform: process.platform, homeDir: homedir(), launcher };

try {
  const detected = await adapter.detect(ctx);
  console.log(`detect: ${detected.status} (${detected.version ?? "?"})`);
  if (detected.status !== "ready") throw new Error(detected.error ?? detected.status);
  const recorder = recorderFromEnv(
    { ...process.env, MYTHRA_RECORD_DIR: recordDir },
    { provider: "openrouter", scenario, scrub: { homeDir: homedir(), secrets: [key] } },
  );
  const s = await adapter.open({
    cwd: repo,
    model,
    effort: "low",
    permissionMode: "full",
    env,
    launcher,
    recorder,
  });
  console.log(
    `${scenario}: ${s.init.auth.label} (${s.init.auth.billing}), codex ${s.init.version}`,
  );
  const prompt = live
    ? "Reply with exactly the word: hello"
    : "Run the command you're given, then say done.";
  const r = new TurnReader(s.send({ text: prompt, effort: "low" }));
  const events = await r.finish(120_000);
  console.log("  events:", events.map((e) => e.type).join(", "));
  console.log("  end:", JSON.stringify(r.terminal()), "problems:", turnStreamProblems(events));
  await s.close();
} finally {
  await adapter.dispose();
  server.close();
}

mkdirSync(out, { recursive: true });
const recorded = readdirSync(recordDir).find((f) => f.startsWith(`openrouter-${scenario}-`));
if (!recorded) throw new Error("nothing was recorded");
const text = readFileSync(join(recordDir, recorded), "utf8");
if (text.includes(key)) throw new Error("the key reached the recording; not writing it");
writeFileSync(join(out, `${scenario}.jsonl`), text);
if (!live)
  writeFileSync(join(out, "loopback-upstream.json"), `${JSON.stringify(upstream, null, 2)}\n`);
console.log(`fixture ${scenario}.jsonl: ${text.split("\n").length} lines`);
// Codex's plugin sync can hold a folder in the throwaway home for a moment after it exits.
try {
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
} catch (e) {
  console.error(`Couldn't remove ${root} yet (${(e as Error).message}); delete it by hand.`);
  process.exitCode = 1;
}

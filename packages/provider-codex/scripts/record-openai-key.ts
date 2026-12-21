// Records the Codex API-key fixture (M3.32): one small turn through the installed `codex app-server`
// on Mythra's `mythra-openai` route, as Mythra configures it for a user who chose API-key billing.
//
//   MYTHRA_RECORD=1 node packages/provider-codex/scripts/record-openai-key.ts
//
// Codex talks to a loopback stand-in for OpenAI's Responses API that asks for one command (it prints
// whether the key's variable reached it) and then answers "done", so the frames Codex sends and
// receives are real while nothing goes to OpenAI: the key is a decoy, and API billing is never used
// to record (decisions/0011). Codex runs with a throwaway CODEX_HOME, so no session file, sign-in or
// trust entry lands in the user's own home, and the recorder scrubs the key and the home folder.
// Writes fixtures/openai-key/loopback.jsonl and what Codex sent upstream (tool kinds, header names,
// whether the bearer was the key) beside it.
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
import { createCodexBillingAdapter } from "../src/index.ts";

if (process.env.MYTHRA_RECORD !== "1") {
  console.error("Set MYTHRA_RECORD=1: this starts the installed Codex.");
  process.exit(2);
}
const key = `sk-proj-decoy-${Date.now().toString(36)}`;
const model = "gpt-5.5";
const out = fileURLToPath(new URL("../fixtures/openai-key/", import.meta.url));
const root = mkdtempSync(join(process.env.MYTHRA_RECORD_ROOT ?? tmpdir(), "mythra-oai-fixture-"));
const recordDir = join(root, "record");
const codexHome = join(root, "codex-home");
const repo = join(root, "repo");
for (const d of [recordDir, codexHome, repo]) mkdirSync(d, { recursive: true });
execFileSync("git", ["init", "-q"], { cwd: repo });

// ── The loopback stand-in for OpenAI ───────────────────────────────────────────────────────────
const upstream: unknown[] = [];
const sse = (events: { type: string }[]) =>
  events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => {
    body += c;
  });
  req.on("end", () => {
    const url = req.url ?? "";
    if (req.method === "GET" && url.startsWith("/v1/models")) {
      upstream.push({ path: url, bearerIsKey: req.headers.authorization === `Bearer ${key}` });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: model, object: "model" }] }));
      return;
    }
    const json = JSON.parse(body || "{}") as {
      input?: { type?: string }[];
      tools?: unknown[];
      store?: unknown;
      include?: unknown;
    };
    // What reached "OpenAI": header names (values can identify the machine) and tool kinds.
    upstream.push({
      path: url,
      headers: Object.keys(req.headers).sort(),
      bearerIsKey: req.headers.authorization === `Bearer ${key}`,
      store: json.store ?? null,
      include: json.include ?? null,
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
    const command =
      process.platform === "win32"
        ? 'Write-Output ("KEY=[" + $env:MYTHRA_OPENAI_API_KEY + "]")'
        : 'echo "KEY=[$MYTHRA_OPENAI_API_KEY]"';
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
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as { port: number }).port;

const adapter = createCodexBillingAdapter({
  apiKey: async () => key,
  apiBase: `http://127.0.0.1:${port}/v1`,
  serverFolder: join(root, "server"),
  supervisorOptions: { idleMs: 0 },
});
const launcher = createProcessLauncher({ helperPath: process.env.MYTHRA_SPAWN_HELPER ?? null });
const env = { ...buildProviderEnv({ parent: process.env }), CODEX_HOME: codexHome };
const ctx = { env, platform: process.platform, homeDir: homedir(), launcher };

try {
  // The throwaway home has no ChatGPT sign-in: the key's route doesn't need one.
  const signIn = await adapter.detect({ ...ctx, billing: "subscription" });
  console.log(`detect on the sign-in: ${signIn.status}`);
  const detected = await adapter.detect({ ...ctx, billing: "apiKey" });
  console.log(`detect on the key: ${detected.status} (${detected.version ?? "?"})`);
  if (detected.status !== "ready") throw new Error(detected.error ?? detected.status);
  const recorder = recorderFromEnv(
    { ...process.env, MYTHRA_RECORD_DIR: recordDir },
    { provider: "codex", scenario: "openai-key", scrub: { homeDir: homedir(), secrets: [key] } },
  );
  const s = await adapter.open({
    cwd: repo,
    model,
    effort: "low",
    permissionMode: "full",
    billing: "apiKey",
    env,
    launcher,
    recorder,
  });
  console.log(`session: ${s.init.auth.label} (${s.init.auth.billing}), codex ${s.init.version}`);
  const r = new TurnReader(s.send({ text: "Run the command you're given, then say done." }));
  const events = await r.finish(120_000);
  console.log("  events:", events.map((e) => e.type).join(", "));
  console.log("  end:", JSON.stringify(r.terminal()), "problems:", turnStreamProblems(events));
  await s.close();
} finally {
  await adapter.dispose();
  server.close();
}

mkdirSync(out, { recursive: true });
const recorded = readdirSync(recordDir).find((f) => f.startsWith("codex-openai-key-"));
if (!recorded) throw new Error("nothing was recorded");
const text = readFileSync(join(recordDir, recorded), "utf8");
if (text.includes(key)) throw new Error("the key reached the recording; not writing it");
writeFileSync(join(out, "loopback.jsonl"), text);
writeFileSync(join(out, "loopback-upstream.json"), `${JSON.stringify(upstream, null, 2)}\n`);
console.log(`fixture loopback.jsonl: ${text.split("\n").length} lines`);
// Codex's plugin sync can hold a folder in the throwaway home for a moment after it exits.
try {
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
} catch (e) {
  console.error(`Couldn't remove ${root} yet (${(e as Error).message}); delete it by hand.`);
  process.exitCode = 1;
}

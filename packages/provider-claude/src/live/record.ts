// Records the Claude fixtures (M3.4) against the installed CLI: a plain answer, one approval, one
// interrupted tool and a message mentioning files, each a tiny Haiku turn in a temp folder with
// isolated settings and no saved history. Paid, so opt-in only and never part of `pnpm check`:
//   MYTHRA_RECORD=1 node packages/provider-claude/src/live/record.ts [stream|approval|interrupt|mention]
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createFileRecorder,
  createProcessLauncher,
  type ProviderSession,
  TurnReader,
} from "@mythra/provider-kit";
import { createClaudeAdapter } from "../adapter.ts";
import { buildClaudeEnv } from "../env.ts";
import { FIXTURE_DIR } from "../fake/harness.ts";
import { sanitizeFixture } from "./sanitize.ts";

interface Plan {
  mode: string;
  prompt: string;
  /** Files written in the temp folder first, by relative path. */
  files?: Record<string, string>;
  drive: (s: ProviderSession, r: TurnReader) => Promise<void>;
}

const PLANS: Record<string, Plan> = {
  stream: { mode: "default", prompt: "Reply with exactly: Hello there.", drive: async () => {} },
  approval: {
    mode: "default",
    prompt: "Use the Write tool to create note.txt containing the word hi. Do nothing else.",
    drive: async (s, r) => {
      const req = await r.waitFor("request.opened", 60_000);
      const allow = req.options.find((o) => o.kind === "allow");
      await s.respond(req.requestId, { kind: "approval", optionId: allow?.id ?? "allow" });
    },
  },
  interrupt: {
    mode: "bypassPermissions",
    prompt: "Run this shell command and wait for it to finish: ping -n 30 127.0.0.1",
    drive: async (s, r) => {
      await r.waitFor("tool.started", 60_000);
      await new Promise((ok) => setTimeout(ok, 2_000));
      await s.interrupt();
    },
  },
  // quirk: CLAUDE-075
  mention: {
    mode: "default",
    files: {
      "marker.txt": "The marker is PLUM-4821.\n",
      "notes dir/second file.md": "Second marker: FIG-7730.\n",
    },
    prompt:
      'Without using any tools, reply with only the two markers from @marker.txt and @"notes dir/second file.md".',
    drive: async () => {},
  },
};

async function record(name: string, plan: Plan): Promise<void> {
  const home = homedir();
  const cwd = mkdtempSync(join(tmpdir(), "mythra-claude-rec-"));
  for (const [rel, text] of Object.entries(plan.files ?? {})) {
    mkdirSync(dirname(join(cwd, rel)), { recursive: true });
    writeFileSync(join(cwd, rel), text);
  }
  const launcher = createProcessLauncher();
  const env = buildClaudeEnv({
    parent: process.env,
    homeDir: home,
    billing: "subscription",
    platform: process.platform,
  });
  // No billing choice: detection and the session bill the sign-in, never a key.
  const adapter = createClaudeAdapter({ isolated: () => true });
  const found = await adapter.detect({
    env: process.env,
    platform: process.platform,
    homeDir: home,
    launcher,
  });
  if (found.status !== "ready")
    throw new Error(`Claude isn't ready: ${found.status} ${found.error ?? ""}`);
  const sdk = JSON.parse(
    readFileSync(
      new URL("../../node_modules/@anthropic-ai/claude-agent-sdk/package.json", import.meta.url),
      "utf8",
    ),
  ) as { version: string };
  const path = join(FIXTURE_DIR, `${name}.jsonl`);
  const recorder = createFileRecorder({
    path,
    provider: "claude",
    scenario: name,
    versions: { cli: found.version ?? "unknown", sdk: sdk.version },
    scrub: { homeDir: home },
  });
  const s = await adapter.open({
    cwd,
    model: "haiku",
    effort: "low",
    permissionMode: plan.mode,
    // Nobody resumes a recording: keep it out of the user's Claude Code history (CLAUDE-074).
    ephemeral: true,
    env,
    launcher,
    recorder,
  });
  try {
    const r = new TurnReader(s.send({ text: plan.prompt }));
    await plan.drive(s, r);
    const events = await r.finish(120_000);
    console.log(name, events.map((e) => e.type).join(" "), JSON.stringify(r.terminal()));
  } finally {
    await s.close();
    rmSync(cwd, { recursive: true, force: true });
  }
  writeFileSync(path, sanitizeFixture(readFileSync(path, "utf8"), home));
}

if (process.env.MYTHRA_RECORD !== "1") {
  console.error("Recording runs paid turns; set MYTHRA_RECORD=1 to confirm.");
  process.exit(2);
}
for (const name of process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(PLANS)) {
  const plan = PLANS[name];
  if (!plan) throw new Error(`unknown fixture ${name}`);
  await record(name, plan);
}

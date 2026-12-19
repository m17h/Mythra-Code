// Regenerates src/generated/ from the installed Codex (CODEX-037: bindings come from the binary
// and record the version they came from). Only the transitive closure of the types the adapter
// uses is kept, so the folder stays small; the full output is ~1,000 files.
//
//   node packages/provider-codex/scripts/generate-bindings.mjs [path-to-codex]
//
// quirk: CODEX-037
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOTS = [
  "RequestId",
  "v2/AskForApproval",
  "v2/SandboxMode",
  "v2/SandboxPolicy",
  "v2/CommandExecutionRequestApprovalParams",
  "v2/FileChangeRequestApprovalParams",
  "v2/PermissionsRequestApprovalParams",
  "v2/ToolRequestUserInputParams",
  "v2/McpServerElicitationRequestParams",
  "ExecCommandApprovalParams",
  "ApplyPatchApprovalParams",
  "v2/TurnStartedNotification",
  "v2/TurnCompletedNotification",
  "v2/ItemStartedNotification",
  "v2/ItemCompletedNotification",
  "v2/AgentMessageDeltaNotification",
  "v2/ReasoningSummaryTextDeltaNotification",
  "v2/ReasoningTextDeltaNotification",
  "v2/CommandExecutionOutputDeltaNotification",
  "v2/ServerRequestResolvedNotification",
  "v2/ThreadStatusChangedNotification",
  "v2/ErrorNotification",
  "v2/AccountUpdatedNotification",
  "v2/AccountRateLimitsUpdatedNotification",
  "v2/TurnPlanUpdatedNotification",
  "v2/ThreadClosedNotification",
  "v2/ThreadTokenUsageUpdatedNotification",
  "v2/ConfigWarningNotification",
  "v2/WarningNotification",
  "InitializeParams",
  "InitializeResponse",
  "v2/GetAccountResponse",
  "v2/GetAccountRateLimitsResponse",
  "v2/ModelListParams",
  "v2/ModelListResponse",
  "v2/ThreadStartParams",
  "v2/ThreadStartResponse",
  "v2/ThreadResumeParams",
  "v2/ThreadResumeResponse",
  "v2/ThreadReadParams",
  "v2/TurnStartParams",
  "v2/TurnStartResponse",
  "v2/TurnSteerParams",
  "v2/TurnSteerResponse",
  "v2/TurnInterruptParams",
  "v2/CommandExecutionRequestApprovalResponse",
  "v2/FileChangeRequestApprovalResponse",
  "v2/PermissionsRequestApprovalResponse",
  "v2/ToolRequestUserInputResponse",
  "v2/McpServerElicitationRequestResponse",
  "ExecCommandApprovalResponse",
  "ApplyPatchApprovalResponse",
];

const pkg = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(pkg, "src", "generated");
const codex = process.argv[2] ?? "codex";
const version = execFileSync(codex, ["--version"], { encoding: "utf8", timeout: 10_000 }).trim();
const tmp = mkdtempSync(join(tmpdir(), "codex-ts-"));
try {
  execFileSync(codex, ["app-server", "generate-ts", "--experimental", "--out", tmp], {
    stdio: "inherit",
    timeout: 120_000,
  });
  const seen = new Set();
  const queue = [...ROOTS];
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const text = readFileSync(join(tmp, `${name}.ts`), "utf8");
    for (const m of text.matchAll(/from "(\.{1,2}\/[^"]+)"/g)) {
      queue.push(posix.normalize(posix.join(posix.dirname(name), m[1])));
    }
  }
  rmSync(outDir, { recursive: true, force: true });
  for (const name of [...seen].sort()) {
    const text = readFileSync(join(tmp, `${name}.ts`), "utf8")
      .replace(/from "(\.{1,2}\/[^"]+)"/g, 'from "$1.ts"')
      .replace(/^\/\/ GENERATED CODE! DO NOT MODIFY BY HAND!/, `// @generated from ${version}`);
    const file = join(outDir, `${name}.ts`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const index = [...ROOTS]
    .map((r) => `export type { ${posix.basename(r)} } from "./${r}.ts";`)
    .join("\n");
  writeFileSync(
    join(outDir, "index.ts"),
    `// @generated from ${version} by scripts/generate-bindings.mjs\n` +
      `export const BINDINGS_VERSION = ${JSON.stringify(version)};\n${index}\n`,
  );
  const biome = join(pkg, "..", "..", "node_modules", ".bin", "biome");
  if (existsSync(`${biome}.cmd`) || existsSync(biome)) {
    execFileSync(
      `${biome}${process.platform === "win32" ? ".cmd" : ""}`,
      ["format", "--write", relative(process.cwd(), outDir)],
      { stdio: "inherit", shell: process.platform === "win32" },
    );
  }
  console.log(`${seen.size} files from ${version} into ${outDir}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// The anonymous usage counts in the engine process (decisions/0023): what this build says it is, which
// model names may leave the computer, and the request itself. Only the beta and the release send; a dev
// build, staging and the perf shell never do.
import { release } from "node:os";
import type { engine as core } from "@mythra/core";
import { ProviderId } from "@mythra/protocol";
import { OTHER_MODEL, type UsageReport } from "@mythra/protocol/usage-report";
import { findPrice, type PricingTable } from "@mythra/usage";

type UsageCountsPort = core.UsageCountsPort;

const ENDPOINT = "https://usage.mythra.work/v1/report";
const TIMEOUT_MS = 10_000;
const CHANNELS: Record<string, UsageReport["channel"]> = {
  "com.kiwi.harness": "stable",
  "com.mythra.code.beta": "beta",
};

/** `DO_NOT_TRACK=1`, the environment variable many tools go by. */
export function doNotTrack(env: NodeJS.ProcessEnv): boolean {
  return !["", "0", "false"].includes(env.DO_NOT_TRACK?.trim().toLowerCase() ?? "");
}

/** The server, or null: this build sends nothing. A dev build sends only to one on this computer. */
function endpoint(o: { dev: boolean; appId: string; env: NodeJS.ProcessEnv }): string | null {
  if (!o.dev) return CHANNELS[o.appId] ? ENDPOINT : null;
  const url = URL.parse(o.env.MYTHRA_USAGE_URL ?? "");
  return url && ["localhost", "127.0.0.1"].includes(url.hostname) ? url.href : null;
}

/** Windows 11 calls itself 10.0 with a build from 22000 on; macOS 26 runs on Darwin 25, 15 on 24. */
export function osMajor(platform: NodeJS.Platform, version: string): number {
  const [major = 0, , build = 0] = version.split(".").map(Number);
  if (platform === "darwin") return major >= 25 ? major + 1 : major - 9;
  return major === 10 && build >= 22000 ? 11 : major;
}

// A name made only of these and of version numbers is one a provider gave its model.
const WORDS = new Set(
  (
    "claude opus sonnet haiku fable gpt codex sol terra luna astra mini nano pro max turbo composer cursor " +
    "auto default gemini flash lite grok deepseek kimi glm fast thinking none low medium high xhigh preview"
  ).split(" "),
);

/**
 * The public ID of the model a turn ran on. A custom endpoint or a fine-tuned model can have a company's
 * name in it, so one that isn't known to be public is only "other".
 */
export function publicModel(table: PricingTable, provider: string, model: string, at: Date) {
  const known = ProviderId.safeParse(provider);
  const price = known.success ? findPrice(table, known.data, model, at) : null;
  if (price) return price.model;
  const id = model
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "")
    .replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, "");
  const parts = id.split("-");
  const isPublic =
    provider !== "openrouter" &&
    WORDS.has(parts[0] ?? "") &&
    parts.length <= 8 &&
    parts.every((p) => WORDS.has(p) || /^[a-z]?\d{1,2}(\.\d{1,2})?$/.test(p));
  return isPublic ? id : OTHER_MODEL;
}

export interface UsageCountsOptions {
  appId: string;
  version: string;
  dev: boolean;
  env: NodeJS.ProcessEnv;
  pricing: () => PricingTable;
  inUse: () => boolean;
}

export function createUsageCounts(o: UsageCountsOptions): UsageCountsPort | null {
  const url = endpoint(o);
  if (!url) return null;
  return {
    blocked: doNotTrack(o.env),
    app: {
      // Run from source, the version isn't one the server takes.
      version: o.version.replace(/^0\.0\.0-.*/, "0.0.0-dev"),
      channel: CHANNELS[o.appId] ?? "beta",
      os: process.platform === "darwin" ? "macos" : "windows",
      osVersion: osMajor(process.platform, release()),
      arch: process.arch === "arm64" ? "arm64" : "x64",
    },
    inUse: o.inUse,
    publicModel: (provider, model, at) => publicModel(o.pricing(), provider, model, at),
    async send(report, signal) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(report),
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        });
        await res.body?.cancel();
        return res.ok;
      } catch {
        // Offline, or the server is: the next day tries again.
        return false;
      }
    },
  };
}

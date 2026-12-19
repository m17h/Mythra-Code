// The shareable per-project agent configuration, `.mythra/project.json` in the project folder
// (docs/decisions/0004-project-agent-config.md). Personal overrides are not a file: the engine keeps
// them in its database and passes them to `resolveAgentConfig`.
//
// Rules:
// - The file is versioned. Older versions are migrated in memory on read; the file is rewritten in
//   the current version only by the next update. A newer version is read as far as we understand it
//   and never written, so an older Mythra can't clobber a teammate's newer file.
// - Updates are read-modify-write on the raw JSON: keys this version doesn't know (a newer Mythra's,
//   or a hand-added note) survive at every level.
// - Each top-level section is validated on its own; a broken section is reported and ignored, and
//   the rest still applies.

import { join } from "node:path";
import { AgentSettingsLayer } from "@mythra/protocol";
import { readTextFile, type WriteResult, writeTextFile } from "./textfile.ts";

export const PROJECT_CONFIG_FILE = join(".mythra", "project.json");
export const PROJECT_CONFIG_VERSION = 1;

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type JsonObject = { [k: string]: Json };

/** Upgrades a raw object from version `from` to `from + 1`. Must keep keys it doesn't touch. */
export type Migration = (raw: JsonObject) => JsonObject;
/** Keyed by the version each migration upgrades from. Empty until version 2 exists. */
export const MIGRATIONS: Readonly<Record<number, Migration>> = {};

export interface SectionProblem {
  path: string;
  detail: string;
}

export type ProjectConfigRead =
  | { status: "missing"; path: string }
  | { status: "unreadable"; path: string; revision: string | null; detail: string }
  | {
      status: "ok";
      path: string;
      revision: string;
      /** The version on disk. */
      version: number;
      /** Newer than this build: settings apply as far as understood, writes are refused. */
      newer: boolean;
      /** Migrated to the current version (unless `newer`), every key kept. */
      raw: JsonObject;
      /** The valid sections only. */
      settings: AgentSettingsLayer;
      problems: SectionProblem[];
    };

function isObject(v: unknown): v is JsonObject {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function migrateConfig(
  raw: JsonObject,
  migrations: Readonly<Record<number, Migration>> = MIGRATIONS,
  current = PROJECT_CONFIG_VERSION,
): { raw: JsonObject; version: number; newer: boolean } {
  const v = raw.version;
  // A hand-written file without a version is taken as version 1.
  let version = typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : 1;
  if (version > current) return { raw, version, newer: true };
  let out = raw;
  while (version < current) {
    const step = migrations[version];
    if (!step) throw new Error(`no migration from project config version ${version}`);
    out = step(out);
    version++;
  }
  return {
    raw: { ...out, version: current },
    version: typeof v === "number" ? v : 1,
    newer: false,
  };
}

/** Validates each known section separately. Unknown keys are ignored here and kept in `raw`. */
export function settingsFromRaw(raw: JsonObject): {
  settings: AgentSettingsLayer;
  problems: SectionProblem[];
} {
  const settings: Record<string, unknown> = {};
  const problems: SectionProblem[] = [];
  for (const [key, schema] of Object.entries(AgentSettingsLayer.shape)) {
    if (!(key in raw)) continue;
    const r = schema.safeParse(raw[key]);
    if (r.success) settings[key] = r.data;
    else {
      const detail = r.error.issues
        .map((i) => `${[key, ...i.path].join(".")}: ${i.message}`)
        .join("; ");
      problems.push({ path: key, detail });
    }
  }
  return { settings: settings as AgentSettingsLayer, problems };
}

export async function readProjectConfig(projectRoot: string): Promise<ProjectConfigRead> {
  const path = join(projectRoot, PROJECT_CONFIG_FILE);
  const file = await readTextFile(path);
  if (!file.exists) return { status: "missing", path };
  if (!file.editable) {
    return {
      status: "unreadable",
      path,
      revision: file.revision,
      detail: file.reason ?? "unreadable",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.text);
  } catch (e) {
    return {
      status: "unreadable",
      path,
      revision: file.revision,
      detail: `not JSON: ${String(e)}`,
    };
  }
  if (!isObject(parsed)) {
    return { status: "unreadable", path, revision: file.revision, detail: "not a JSON object" };
  }
  const { raw, version, newer } = migrateConfig(parsed);
  return {
    status: "ok",
    path,
    revision: file.revision as string,
    version,
    newer,
    raw,
    ...settingsFromRaw(raw),
  };
}

/**
 * A deep patch: objects merge, anything else (arrays included) replaces, and `null` removes the key
 * so the value is inherited again.
 */
export type ConfigPatch = { [k: string]: Json | undefined };

export function applyPatch(base: JsonObject, patch: ConfigPatch): JsonObject {
  const out: JsonObject = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null) delete out[k];
    else if (isObject(v)) {
      const merged = applyPatch(isObject(out[k]) ? (out[k] as JsonObject) : {}, v);
      if (Object.keys(merged).length) out[k] = merged;
      else delete out[k];
    } else out[k] = v;
  }
  return out;
}

export type ConfigUpdateResult =
  | WriteResult
  | { status: "invalid"; problems: SectionProblem[] }
  | { status: "newerVersion"; version: number };

/**
 * Applies `patch` if the file still has `expectedRevision` (null: no file yet). Only the sections
 * the patch touches have to be valid afterwards, so one broken hand edit elsewhere doesn't lock the
 * user out of every other setting.
 */
export async function updateProjectConfig(
  projectRoot: string,
  patch: ConfigPatch,
  expectedRevision: string | null,
): Promise<ConfigUpdateResult> {
  const current = await readProjectConfig(projectRoot);
  if (current.status === "unreadable") {
    if (current.revision !== expectedRevision)
      return { status: "conflict", current: await readTextFile(current.path) };
    return { status: "refused", reason: `the file can't be read: ${current.detail}` };
  }
  if (current.status === "ok" && current.newer)
    return { status: "newerVersion", version: current.version };
  const base: JsonObject = current.status === "ok" ? current.raw : {};
  const { version: _drop, ...rest } = applyPatch(base, patch);
  const next: JsonObject = { version: PROJECT_CONFIG_VERSION, ...rest };
  const problems = settingsFromRaw(next).problems.filter((p) => p.path in patch);
  if (problems.length) return { status: "invalid", problems };
  const path = join(projectRoot, PROJECT_CONFIG_FILE);
  return writeTextFile(path, `${JSON.stringify(next, null, 2)}\n`, expectedRevision);
}

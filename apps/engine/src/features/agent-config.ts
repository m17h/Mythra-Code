// Project instructions, per-project agent configuration and presets (PLAN.md M3.17, M3.18;
// decisions/0004). Shared settings live in the project's `.mythra/project.json`; the user's own
// override and their presets live in the engine database. Files carry their own revision (sha256),
// so a stale write is REVISION_CONFLICT without details (the details shape is an integer rev).
//
// `Project.defaultProvider` / `defaultModel` (project.update) predate the agent config. They are
// the base of the personal layer's `roles.main`: an explicit personal override wins over them.
import { basename, isAbsolute, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { engine } from "@mythra/core";
import {
  BUILTIN_DEFAULTS,
  BUILTIN_PRESETS,
  discoverInstructions,
  leadsOutside,
  linkInstructions,
  ownAccessAfter,
  ownLimitsAfter,
  readInstructionFile,
  readProjectConfig,
  resolveAgentConfig,
  updateProjectConfig,
  type WriteResult,
  writeInstructionFile,
} from "@mythra/project-config";
import type {
  AgentPreset,
  AgentSettingsLayer,
  InstructionsOverview,
  Project,
  ProjectId,
  ResolvedAgentConfig,
} from "@mythra/protocol";
import type { RelayEnv } from "@mythra/relay";
import { type Attached, EngineError, loadProject, notFound, type Tx } from "./base.ts";

const INSTRUCTION_NAMES = ["agents.md", "agents.override.md", "claude.md", "claude.local.md"];

interface StoredPreset extends Omit<AgentPreset, "builtin"> {}

function conflict(what: string): engine.EngineError {
  return new EngineError("REVISION_CONFLICT", `${what} changed since it was read; read it again`);
}

function refused(field: string, reason: string): engine.EngineError {
  return new EngineError("INVALID_PARAMS", reason, {
    details: [{ path: [field], message: reason }],
  });
}

function written(r: WriteResult, field: string, what: string): { path: string; revision: string } {
  if (r.status === "written") return { path: r.path, revision: r.revision };
  if (r.status === "conflict") throw conflict(what);
  throw refused(field, r.reason);
}

function inside(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** The personal layer with the project's legacy default provider/model under `roles.main`. */
export function withProjectDefaults(
  project: Project,
  layer: AgentSettingsLayer | null,
): AgentSettingsLayer | null {
  const base = {
    ...(project.defaultProvider ? { provider: project.defaultProvider } : {}),
    ...(project.defaultModel ? { model: project.defaultModel } : {}),
  };
  if (Object.keys(base).length === 0) return layer;
  const main = { ...base, ...(layer?.roles?.main ?? {}) };
  return { ...(layer ?? {}), roles: { ...(layer?.roles ?? {}), main } };
}

export class AgentConfigFeature {
  readonly #a: Attached;
  readonly #env: RelayEnv | undefined;

  constructor(a: Attached, env?: RelayEnv) {
    this.#a = a;
    this.#env = env;
  }

  // ── queries ──────────────────────────────────────────────────────────────────────────────────

  async overview(projectId: ProjectId): Promise<InstructionsOverview> {
    const project = await loadProject(this.#a.store, projectId);
    return discoverInstructions(project.path, { env: this.#env, isolated: await this.#isolated() });
  }

  async read(projectId: ProjectId, path: string): Promise<unknown> {
    const project = await loadProject(this.#a.store, projectId);
    const root = resolve(project.path);
    let target: string;
    let readOnly: boolean;
    if (isAbsolute(path)) {
      // Only a file the overview lists: never an arbitrary file on the machine.
      const overview = await this.overview(projectId);
      const layer = overview.layers.find((l) => resolve(l.path) === resolve(path));
      if (!layer) throw notFound("instruction file", path);
      target = layer.path;
      readOnly = layer.readOnly;
    } else {
      target = resolve(root, path);
      if (!inside(root, target) || !INSTRUCTION_NAMES.includes(basename(target).toLowerCase())) {
        throw refused("path", "not an instruction file inside the project");
      }
      readOnly = await leadsOutside(root, target);
    }
    const f = await readInstructionFile(target);
    return {
      path: f.path,
      exists: f.exists,
      text: f.text,
      revision: f.revision,
      bytes: f.bytes,
      readOnly,
      editable: f.editable && !readOnly,
      ...(f.reason ? { reason: f.reason } : {}),
    };
  }

  async get(projectId: ProjectId): Promise<unknown> {
    const project = await loadProject(this.#a.store, projectId);
    const [read, personal] = await Promise.all([
      readProjectConfig(project.path),
      this.#personal(projectId),
    ]);
    const file =
      read.status === "ok"
        ? {
            status: "ok" as const,
            path: read.path,
            revision: read.revision,
            newer: read.newer,
            settings: read.settings,
            problems: read.problems,
          }
        : {
            status: read.status,
            path: read.path,
            revision: read.status === "unreadable" ? read.revision : null,
            newer: false,
            settings: {},
            problems: read.status === "unreadable" ? [{ path: "", detail: read.detail }] : [],
          };
    const resolved = resolveAgentConfig({
      project: file.settings,
      personal: withProjectDefaults(project, personal.layer),
      customPresets: await this.#presets(),
    });
    return { file, personal, resolved };
  }

  /** The effective config for a project: what Settings shows is what applies. */
  async resolved(projectId: ProjectId): Promise<ResolvedAgentConfig> {
    return ((await this.get(projectId)) as { resolved: ResolvedAgentConfig }).resolved;
  }

  /** The limits the engine enforces on delegation and follow-ups. */
  readonly agents: engine.AgentConfigPort = {
    subagents: async (id) => (await this.resolved(id as ProjectId)).effective.subagents,
    followUps: async (id) => (await this.resolved(id as ProjectId)).effective.followUps,
  };

  async listPresets(): Promise<unknown> {
    const rows = await this.#a.store.all<{ rev: number; doc: string }>(
      "SELECT rev, doc FROM agent_presets ORDER BY id",
    );
    const custom = rows.map((r) => ({
      ...(JSON.parse(r.doc) as StoredPreset),
      builtin: false,
      rev: r.rev,
    }));
    return { presets: [...BUILTIN_PRESETS, ...custom] };
  }

  // ── commands ─────────────────────────────────────────────────────────────────────────────────

  async command(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const args = call.args as Record<string, unknown> & { projectId: ProjectId };
    switch (call.method) {
      case "instructions.write": {
        const project = await loadProject(this.#a.store, args.projectId);
        const a = call.args as { relPath: string; text: string; expectedRevision: string | null };
        const r = await writeInstructionFile(project.path, a.relPath, a.text, a.expectedRevision);
        return written(r, "relPath", a.relPath);
      }
      case "instructions.link":
        return this.#link(call);
      case "projectConfig.update": {
        const project = await loadProject(this.#a.store, args.projectId);
        const a = call.args as { patch: Record<string, never>; expectedRevision: string | null };
        const r = await updateProjectConfig(project.path, a.patch, a.expectedRevision);
        if (r.status === "invalid") {
          throw new EngineError("INVALID_PARAMS", "the patch leaves a section invalid", {
            details: r.problems.map((p) => ({
              path: ["patch", ...p.path.split(".")],
              message: p.detail,
            })),
          });
        }
        if (r.status === "newerVersion") {
          throw new EngineError(
            "INVALID_STATE",
            `the project file was written by a newer Mythra (version ${r.version})`,
            { details: { state: "newerVersion" } },
          );
        }
        const { revision } = written(r, "patch", "the project file");
        await this.#keepOwnChoices(call, tx, project, revision);
        return { revision };
      }
      case "projectConfig.setPersonal":
        return this.#setPersonal(call, tx);
      case "presets.save":
        return this.#savePreset(call, tx);
      case "presets.remove": {
        const { id } = call.args as { id: string };
        if (BUILTIN_PRESETS.some((p) => p.id === id)) {
          throw refused("id", "a built-in preset can't be removed");
        }
        tx.write({ sql: "DELETE FROM agent_presets WHERE id = ?", params: [id] });
        return {};
      }
      default:
        throw new EngineError(
          "CAPABILITY_UNSUPPORTED",
          `${call.method} is not an agent config method`,
        );
    }
  }

  async #link(call: engine.CommandCall): Promise<unknown> {
    const a = call.args as {
      projectId: ProjectId;
      dir: string;
      expected: { agents: string | null; claude: string | null };
      resolution?: "useAgents" | "useClaude" | "keepBoth";
    };
    const project = await loadProject(this.#a.store, a.projectId);
    const root = resolve(project.path);
    const dir = resolve(root, a.dir);
    if (!inside(root, dir)) throw refused("dir", "the folder is outside the project");
    for (const name of ["AGENTS.md", "CLAUDE.md", ".claude/CLAUDE.md"]) {
      if (await leadsOutside(root, resolve(dir, name))) {
        throw refused("dir", `${name} is a link to a file outside the project`);
      }
    }
    const r = await linkInstructions(dir, {
      expected: a.expected,
      ...(a.resolution ? { resolution: a.resolution } : {}),
    });
    switch (r.status) {
      case "linked":
        return { status: "linked", written: r.written, sync: r.sync };
      case "unchanged":
        return { status: "unchanged", written: [], sync: r.sync };
      case "conflict":
      case "partial":
        throw conflict("AGENTS.md or CLAUDE.md");
      case "needsResolution":
        throw new EngineError("INVALID_STATE", "the two files differ; choose which text to keep", {
          details: { state: "needsResolution" },
        });
      case "refused":
        throw refused("dir", r.reason);
    }
  }

  async #setPersonal(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const a = call.args as {
      projectId: ProjectId;
      layer: AgentSettingsLayer | null;
      expectedRev: number;
    };
    await loadProject(this.#a.store, a.projectId);
    const { rev } = await this.#personal(a.projectId);
    if (rev !== a.expectedRev) {
      throw new EngineError(
        "REVISION_CONFLICT",
        `expected revision ${a.expectedRev}, it is ${rev}`,
        {
          details: { current: rev },
        },
      );
    }
    this.#writePersonal(call, tx, a.projectId, a.layer, rev + 1);
    return { rev: rev + 1 };
  }

  #writePersonal(
    call: engine.CommandCall,
    tx: Tx,
    projectId: ProjectId,
    layer: AgentSettingsLayer | null,
    rev: number,
  ): void {
    tx.write({
      sql: `INSERT INTO personal_agent_config (project_id, rev, updated_at, doc) VALUES (?, ?, ?, ?)
            ON CONFLICT (project_id) DO UPDATE SET rev = excluded.rev,
              updated_at = excluded.updated_at, doc = excluded.doc`,
      params: [projectId, rev, call.at, JSON.stringify(layer)],
    });
  }

  /**
   * An access level or a limit the user chose for the project's file is their own choice too. The
   * file travels with the repository, so a level above "Ask first", or a limit looser than Mythra's,
   * counts only from this copy (decisions/0018).
   */
  async #keepOwnChoices(
    call: engine.CommandCall,
    tx: Tx,
    project: Project,
    revision: string,
  ): Promise<void> {
    const { patch } = call.args as { patch: Record<string, unknown> };
    const [file, personal, custom] = await Promise.all([
      readProjectConfig(project.path),
      this.#personal(project.id),
      this.#presets(),
    ]);
    // Changed again since: that isn't what the user chose.
    if (file.status !== "ok" || file.revision !== revision) return;
    const own = personal.layer ?? {};
    const { access: _a, subagents: _s, followUps: _f, ...rest } = own;
    const presets = [...BUILTIN_PRESETS, ...custom];
    const access = ownAccessAfter(patch, file.settings, own, presets);
    const limits = ownLimitsAfter(patch, file.settings, own, presets, BUILTIN_DEFAULTS);
    const next = { ...rest, ...(access ? { access } : {}), ...limits };
    if (isDeepStrictEqual(next, own)) return;
    const layer = Object.keys(next).length ? next : null;
    this.#writePersonal(call, tx, project.id, layer, personal.rev + 1);
  }

  async #savePreset(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { preset, expectedRev } = call.args as { preset: StoredPreset; expectedRev?: number };
    if (BUILTIN_PRESETS.some((p) => p.id === preset.id)) {
      throw refused("preset.id", "a built-in preset can't be replaced");
    }
    const row = await this.#a.store.get<{ rev: number }>(
      "SELECT rev FROM agent_presets WHERE id = ?",
      [preset.id],
    );
    const rev = row?.rev ?? 0;
    if (expectedRev !== undefined && expectedRev !== rev) {
      throw new EngineError("REVISION_CONFLICT", `expected revision ${expectedRev}, it is ${rev}`, {
        details: { current: rev },
      });
    }
    tx.write({
      sql: `INSERT INTO agent_presets (id, rev, updated_at, doc) VALUES (?, ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET rev = excluded.rev, updated_at = excluded.updated_at,
              doc = excluded.doc`,
      params: [preset.id, rev + 1, call.at, JSON.stringify(preset)],
    });
    return { id: preset.id, rev: rev + 1 };
  }

  async #personal(projectId: string): Promise<{ layer: AgentSettingsLayer | null; rev: number }> {
    const row = await this.#a.store.get<{ rev: number; doc: string }>(
      "SELECT rev, doc FROM personal_agent_config WHERE project_id = ?",
      [projectId],
    );
    return row
      ? { layer: JSON.parse(row.doc) as AgentSettingsLayer | null, rev: row.rev }
      : { layer: null, rev: 0 };
  }

  async #presets(): Promise<AgentPreset[]> {
    const rows = await this.#a.store.all<{ doc: string }>("SELECT doc FROM agent_presets");
    return rows.map((r) => ({ ...(JSON.parse(r.doc) as StoredPreset), builtin: false }));
  }

  async #isolated(): Promise<Partial<Record<"claude" | "codex", boolean>>> {
    const row = await this.#a.store.get<{ doc: string }>("SELECT doc FROM settings WHERE id = 1");
    const providers = row
      ? ((JSON.parse(row.doc) as { providers?: Record<string, { isolated?: boolean }> })
          .providers ?? {})
      : {};
    return { claude: !!providers.claude?.isolated, codex: !!providers.codex?.isolated };
  }
}

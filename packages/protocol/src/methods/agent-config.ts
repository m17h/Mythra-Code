// Project instructions, per-project agent configuration and presets (PLAN.md M3.17, M3.18;
// decisions/0004). Files carry their own revision (sha256 of the bytes), so these commands take an
// `expectedRevision` in args instead of `cmd.expectRev`; a mismatch is REVISION_CONFLICT.
import { z } from "zod";
import {
  AgentPreset,
  AgentSettingsLayer,
  InstructionsOverview,
  InstructionsSyncStatus,
  ResolvedAgentConfig,
} from "../entities/index.ts";
import { ProjectId } from "../ids.ts";
import { Count, Empty, Rev, Sha256Hex } from "../primitives.ts";
import { command, MiB, none, query } from "./define.ts";

/** `.mythra/project.json` as read: the file's state and its valid sections. */
export const ProjectConfigFile = z.object({
  status: z.enum(["missing", "unreadable", "ok"]),
  path: z.string(),
  /** Pass back as `expectedRevision`; null when there is no file. */
  revision: Sha256Hex.nullable(),
  /** Written by a newer Mythra: applied as far as understood, never written. */
  newer: z.boolean(),
  settings: AgentSettingsLayer,
  problems: z.array(z.object({ path: z.string(), detail: z.string() })),
});
export type ProjectConfigFile = z.infer<typeof ProjectConfigFile>;

/** A JSON patch of the project file: `null` removes a key, objects merge. */
const ConfigPatch = z.record(z.string(), z.json());

const UserPreset = AgentPreset.omit({ builtin: true });

export const agentConfigCommands = {
  /** Writes one project instruction file (AGENTS.md, CLAUDE.md, ...); global layers are read-only. */
  "instructions.write": command(
    "host",
    none,
    z.object({
      projectId: ProjectId,
      /** Relative to the project root, `/`-separated. */
      relPath: z.string().min(1),
      text: z.string().max(MiB),
      /** The revision the user edited; null creates the file. */
      expectedRevision: Sha256Hex.nullable(),
    }),
    z.object({ path: z.string(), revision: Sha256Hex }),
  ),
  /** Makes AGENTS.md the canonical text and CLAUDE.md an `@AGENTS.md` import (decisions/0004). */
  "instructions.link": command(
    "host",
    none,
    z.object({
      projectId: ProjectId,
      /** The folder, relative to the project root; "" is the root. */
      dir: z.string(),
      expected: z.object({ agents: Sha256Hex.nullable(), claude: Sha256Hex.nullable() }),
      /** Required when the two files diverged. */
      resolution: z.enum(["useAgents", "useClaude", "keepBoth"]).optional(),
    }),
    z.object({
      status: z.enum(["linked", "unchanged"]),
      written: z.array(z.string()),
      sync: InstructionsSyncStatus,
    }),
  ),
  "projectConfig.update": command(
    "host",
    none,
    z.object({ projectId: ProjectId, patch: ConfigPatch, expectedRevision: Sha256Hex.nullable() }),
    z.object({ revision: Sha256Hex }),
  ),
  /** The user's own override for one project, kept in the engine's database; null clears it. */
  "projectConfig.setPersonal": command(
    "host",
    none,
    z.object({
      projectId: ProjectId,
      layer: AgentSettingsLayer.nullable(),
      /** The override's revision the user saw (0 when there is none). */
      expectedRev: Rev,
    }),
    z.object({ rev: Rev }),
  ),
  /** Creates or replaces a user preset; built-in ids can't be replaced. */
  "presets.save": command(
    "host",
    none,
    z.object({ preset: UserPreset, expectedRev: Rev.optional() }),
    z.object({ id: z.string(), rev: Rev }),
  ),
  "presets.remove": command("host", none, z.object({ id: z.string().min(1) }), Empty),
} as const;

export const agentConfigQueries = {
  "instructions.overview": query(z.object({ projectId: ProjectId }), InstructionsOverview),
  /** One file from the overview: a project file by `relPath`, a global or ancestor one by path. */
  "instructions.read": query(
    z.object({ projectId: ProjectId, path: z.string().min(1) }),
    z.object({
      path: z.string(),
      exists: z.boolean(),
      text: z.string(),
      revision: Sha256Hex.nullable(),
      bytes: Count,
      readOnly: z.boolean(),
      editable: z.boolean(),
      reason: z.enum(["tooLarge", "unsupportedEncoding", "unreadable"]).optional(),
    }),
  ),
  "projectConfig.get": query(
    z.object({ projectId: ProjectId }),
    z.object({
      file: ProjectConfigFile,
      personal: z.object({ layer: AgentSettingsLayer.nullable(), rev: Rev }),
      resolved: ResolvedAgentConfig,
    }),
  ),
  "presets.list": query(
    Empty,
    z.object({ presets: z.array(AgentPreset.extend({ rev: Rev.optional() })) }),
  ),
} as const;

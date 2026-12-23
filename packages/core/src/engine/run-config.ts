// A project's saved Run commands, as stored in `run_configs` (protocol.md §5.8).
import type { ProjectId, RunCommandId, RunConfig } from "@mythra/protocol";
import type { Store } from "../store/store.ts";

/** What the row held while a project had a single Run command. */
interface OneCommand {
  run?: string | null;
  beforeEachRun?: string | null;
  cwd?: string;
  updatedAt?: string;
}

/** The one command of a config from before there were several: always the same id. */
const FIRST_ID = "rcm_first" as RunCommandId;

export function runConfigFrom(projectId: string, row: { doc?: unknown } | undefined): RunConfig {
  const id = projectId as ProjectId;
  if (typeof row?.doc !== "string") return { projectId: id, commands: [] };
  const doc = JSON.parse(row.doc) as RunConfig | OneCommand;
  if ("commands" in doc) return doc;
  const { run, beforeEachRun = null, cwd, updatedAt } = doc as OneCommand;
  return {
    projectId: id,
    commands: run
      ? [{ id: FIRST_ID, name: "App", run, beforeEachRun, ...(cwd ? { cwd } : {}) }]
      : [],
    ...(updatedAt ? { updatedAt } : {}),
  };
}

export async function loadRunConfig(store: Store, projectId: string): Promise<RunConfig> {
  return runConfigFrom(
    projectId,
    await store.get("SELECT doc FROM run_configs WHERE project_id = ?", [projectId]),
  );
}

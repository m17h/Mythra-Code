// `plan.read`: a plan as the board shows it (protocol.md §6 "Plans"). A read: the file as the project
// folder has it now, and which of its items agents have.
import type { PlanBoard, ProjectId } from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { planFolder, readPlan } from "./files.ts";
import { planLinks } from "./links.ts";
import { planWords } from "./words.ts";

export async function readBoard(
  core: EngineCore,
  p: { projectId: ProjectId; path: string },
): Promise<PlanBoard> {
  const { project, root } = await planFolder(core, p.projectId);
  const read = await readPlan(root, p.path);
  const { title, revision, sections, items } = read.plan;
  return {
    path: read.path,
    title,
    revision,
    sections: sections.map(({ title, level, path, intro }) => ({ title, level, path, intro })),
    items: items.map(({ body: _, endLine: __, mark: ___, ...item }) => item),
    links: await planLinks(core.store, project.id, read),
    blocked:
      project.kind !== "git"
        ? planWords.notGit
        : project.hasCommit === false
          ? planWords.noCommit
          : null,
  };
}

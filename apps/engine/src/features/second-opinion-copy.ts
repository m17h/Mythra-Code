// The files a second opinion reads (lifecycle.md §9.6, I-O2): the Receipt's, except what an agent acts
// on by itself when it starts in a folder. The change's author may have written those, and it doesn't
// get to instruct its own reviewer or have that one's provider start something for it. So the copy
// has them as they were before the change, and the diff shows what the change does to them.
import { type Git, treeChanges, treeWithEntries } from "@mythra/git";

/** Settings, hooks, MCP servers, skills and instructions of the agents people use, at any depth. */
const FOR_AGENTS =
  /(^|\/)(\.(agents|claude|codex|cursor)(\/.*)?|\.mcp\.json|\.cursorrules|(AGENTS|CLAUDE)(\.[\w-]+)?\.md)$/i;

export interface ReviewFiles {
  tree: string;
  /** The changed paths that are as they were. */
  held: string[];
}

export async function reviewFiles(
  git: Git,
  repo: string,
  base: string,
  tree: string,
): Promise<ReviewFiles> {
  const held = (await treeChanges(git, repo, base, tree)).filter((c) => FOR_AGENTS.test(c.path));
  if (held.length === 0) return { tree, held: [] };
  // Mode 0 takes a path out: the base didn't have it.
  const before = held.map(
    (c) => `${/^0+$/.test(c.oldMode) ? 0 : c.oldMode} ${c.oldOid}\t${c.path}`,
  );
  return { tree: await treeWithEntries(git, repo, tree, before), held: held.map((c) => c.path) };
}

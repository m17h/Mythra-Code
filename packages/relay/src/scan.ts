// Finds skill folders on disk. A skill is a folder with a SKILL.md.
// - Agent skill roots (`~/.claude/skills`, ...) are flat; an entry may be a link or junction.
// - Relay's library nests skills in organising folders (max depth 6) and never follows links
//   (Agent Relay docs §3: "dot folders, OS clutter and symlinks are skipped").
// Links that point back at their own root (cycles) and project skills that resolve outside the
// checkout (escapes) are rejected and reported.
import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { isFile, tryLstat, tryRealpath } from "./fsutil.ts";
import { isWithin } from "./paths.ts";

type ProblemKind = "escape" | "cycle" | "broken-link" | "link-in-library" | "unsafe-registry";

export interface ScanProblem {
  path: string;
  kind: ProblemKind;
  message: string;
}

export interface FoundSkill {
  /** The path as it appears in its root. */
  entryPath: string;
  /** Real path of the skill folder (links and junctions followed). */
  realDir: string;
  via: "direct" | "link";
}

export interface LibrarySkill extends FoundSkill {
  /** Relay's skill id: the leaf folder name. */
  id: string;
  /** Organising folder under `skills/`, "" at the top level. */
  folder: string;
}

const MAX_LIBRARY_DEPTH = 6;

function hidden(name: string): boolean {
  return name.startsWith(".");
}

async function names(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch {
    return [];
  }
}

/**
 * Scans a flat agent skills folder. `confineTo` (a real path) rejects anything that resolves
 * outside it: used for project folders, so a cloned repo can't point a skill at `~/.ssh`.
 */
export async function scanFlatRoot(
  root: string,
  confineTo: string | null,
): Promise<{ skills: FoundSkill[]; problems: ScanProblem[] }> {
  const skills: FoundSkill[] = [];
  const problems: ScanProblem[] = [];
  const rootReal = await tryRealpath(root);
  if (!rootReal) return { skills, problems };
  if (confineTo && !isWithin(rootReal, confineTo)) {
    problems.push({
      path: root,
      kind: "escape",
      message: "skills folder points outside the checkout",
    });
    return { skills, problems };
  }
  for (const name of await names(rootReal)) {
    if (hidden(name)) continue;
    const entryPath = join(root, name);
    const lst = await tryLstat(join(rootReal, name));
    if (!lst) continue;
    const via = lst.isSymbolicLink() ? "link" : "direct";
    const realDir = await tryRealpath(join(rootReal, name));
    if (!realDir) {
      problems.push({ path: entryPath, kind: "broken-link", message: "link target is missing" });
      continue;
    }
    if (isWithin(rootReal, realDir)) {
      problems.push({
        path: entryPath,
        kind: "cycle",
        message: "link points at its own skills folder",
      });
      continue;
    }
    const skillMd = join(realDir, "SKILL.md");
    if (!(await isFile(skillMd))) continue;
    if (confineTo) {
      const mdReal = await tryRealpath(skillMd);
      if (!isWithin(realDir, confineTo) || !mdReal || !isWithin(mdReal, confineTo)) {
        problems.push({
          path: entryPath,
          kind: "escape",
          message: "skill resolves outside the checkout",
        });
        continue;
      }
    }
    skills.push({ entryPath, realDir, via });
  }
  return { skills, problems };
}

/** Walks `<library>/skills`. Folders with a SKILL.md are skills and are not descended into. */
export async function scanLibrary(
  skillsDir: string,
): Promise<{ skills: LibrarySkill[]; problems: ScanProblem[] }> {
  const skills: LibrarySkill[] = [];
  const problems: ScanProblem[] = [];
  const rootReal = await tryRealpath(skillsDir);
  if (!rootReal) return { skills, problems };
  const visited = new Set<string>();
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_LIBRARY_DEPTH || visited.has(dir)) return;
    visited.add(dir);
    for (const name of await names(dir)) {
      if (hidden(name)) continue;
      const p = join(dir, name);
      const lst = await tryLstat(p);
      if (!lst) continue;
      if (lst.isSymbolicLink()) {
        problems.push({
          path: p,
          kind: "link-in-library",
          message: "links inside the library are skipped",
        });
        continue;
      }
      if (!lst.isDirectory()) continue;
      if (await isFile(join(p, "SKILL.md"))) {
        const rel = relative(rootReal, dir);
        skills.push({
          entryPath: p,
          realDir: p,
          via: "direct",
          id: name,
          folder: rel.split(sep).join("/"),
        });
      } else {
        await walk(p, depth + 1);
      }
    }
  };
  await walk(rootReal, 0);
  return { skills, problems };
}

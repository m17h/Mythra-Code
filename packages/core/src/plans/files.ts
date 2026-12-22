// Plan files (product.md §2.23): which Markdown files of a project have checkbox items, and what one
// says now. A path comes from a client, so it's read only when its real path, every link and
// junction resolved, is a Markdown file inside the project folder, of a size a plan has, in UTF-8.
import { readFile, realpath } from "node:fs/promises";
import { extname, relative, sep } from "node:path";
import { type Plan, parsePlan } from "@mythra/plans";
import {
  type ErrorCode,
  PLAN_LIMITS,
  type PlanFile,
  type Project,
  type ProjectId,
} from "@mythra/protocol";
import { isChats } from "../engine/chats.ts";
import type { EngineCore } from "../engine/core.ts";
import { EngineError, invalidState, notFound } from "../engine/errors.ts";
import { loadProject } from "../engine/rows.ts";
import { walkFiles } from "../files/walk.ts";
import { checkReadablePath } from "../visuals/paths.ts";
import { planWords } from "./words.ts";

/** Files considered for the list, and how many are read at once. */
const LISTED_FILES = 50_000;
const WALK_DIRS = 5_000;
const READ_FILES = 400;
const AT_ONCE = 16;

/** A checkbox at the start of a list entry: a cheap look before the file is parsed. */
const BOX = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\][ \t]/m;

const REFUSED: { [reason: string]: ErrorCode } = { missing: "NOT_FOUND", tooLarge: "TOO_LARGE" };

/** What `plan.dispatch` reads and links are made from: one version of one plan file. */
export interface PlanText {
  /** From the project folder, `/`-separated, spelled as the disk has it. */
  path: string;
  plan: Plan;
}

export interface PlanFolder {
  project: Project;
  /** The project folder's real path. */
  root: string;
}

export async function planFolder(core: EngineCore, projectId: ProjectId): Promise<PlanFolder> {
  const project = await loadProject(core.store, projectId);
  if (!project) throw notFound("project", projectId);
  if (isChats(project)) throw invalidState("chat", planWords.chat);
  const root = project.state === "ready" ? await realpath(project.path).catch(() => null) : null;
  if (!root) throw invalidState(project.state, planWords.noFolder);
  return { project, root };
}

export function isMarkdown(path: string): boolean {
  return [".md", ".markdown"].includes(extname(path).toLowerCase());
}

/** A file's text exactly as stored, its byte order mark included; null when it isn't UTF-8. */
export function decodeText(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The plan at `requested`, as the project folder has it now (uncommitted edits included). */
export async function readPlan(root: string, requested: string): Promise<PlanText> {
  const { path, text } = await readMarkdown(root, requested);
  return { path, plan: parsePlan(text) };
}

async function readMarkdown(root: string, requested: string) {
  const found = await checkReadablePath(requested, {
    base: root,
    roots: [root],
    maxBytes: PLAN_LIMITS.fileBytes,
  });
  if (!found.ok) {
    const code = REFUSED[found.reason] ?? "INVALID_PARAMS";
    throw new EngineError(code, planWords.unreadable(requested, found.reason));
  }
  const path = relative(root, found.real).split(sep).join("/");
  if (!isMarkdown(path)) {
    throw new EngineError("INVALID_PARAMS", planWords.unreadable(requested, "notMarkdown"));
  }
  const text = decodeText(await readFile(found.real));
  if (text === null) {
    throw new EngineError("INVALID_PARAMS", planWords.unreadable(requested, "notText"));
  }
  return { path, text };
}

/** `plan.list`: the Markdown files with checkbox items, the likeliest plan first. */
export async function listPlans(
  core: EngineCore,
  p: { projectId: ProjectId },
): Promise<{ plans: PlanFile[] }> {
  const { project, root } = await planFolder(core, p.projectId);
  const listed =
    (project.kind === "git" &&
      (await core.ports.git
        .listFiles?.(project.path, { maxFiles: LISTED_FILES })
        .catch(() => null))) ||
    (await walkFiles(project.path, { maxFiles: LISTED_FILES, maxDirs: WALK_DIRS }));
  const files = listed.files.filter(isMarkdown).sort(byLikelihood).slice(0, READ_FILES);
  const plans = new Map<string, PlanFile>();
  for (let at = 0; at < files.length && plans.size < PLAN_LIMITS.files; at += AT_ONCE) {
    const batch = files.slice(at, at + AT_ONCE);
    for (const plan of await Promise.all(batch.map((path) => summary(root, path)))) {
      // Two names of one file (a link to it) are one plan.
      if (plan && plans.size < PLAN_LIMITS.files) plans.set(plan.path, plan);
    }
  }
  return { plans: [...plans.values()] };
}

async function summary(root: string, listed: string): Promise<PlanFile | null> {
  const read = await readMarkdown(root, listed).catch(() => null);
  if (!read || !BOX.test(read.text)) return null;
  const { title, items } = parsePlan(read.text);
  if (items.length === 0) return null;
  const checked = items.filter((i) => i.checked).length;
  return { path: read.path, title, items: items.length, checked };
}

/** By name (`PLAN.md` first), then nearer the top of the project, then alphabetically. */
function byLikelihood(a: string, b: string): number {
  const depth = (p: string) => p.split("/").length;
  return nameRank(a) - nameRank(b) || depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0);
}

function nameRank(path: string): number {
  const name = (path.split("/").at(-1) ?? "").replace(/\.[^.]+$/, "").toLowerCase();
  if (name === "plan") return 0;
  if (/(^|[^a-z])plan([^a-z]|$)/.test(name)) return 1;
  if (/^(roadmap|todo|to-do|tasks|backlog|milestones|checklist)$/.test(name)) return 2;
  return 3;
}

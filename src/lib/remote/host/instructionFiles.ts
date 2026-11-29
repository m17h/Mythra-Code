import { invoke } from "@tauri-apps/api/core";
import type { TurnRunnerContext } from "../../../hooks/useTurnRunner";
import type { InstructionFileDescriptor } from "../../instructionFiles";
import type { WireInstructionFamily, WireParityRow } from "../wire";
import { HostReadError } from "./scope";
import { REMOTE_INSTRUCTION_FILE_PATHS } from "./parityActions";
import type { operationStamp } from "./stateCommit";

/**
 * Project instruction files (CLAUDE.md, AGENTS.md, CLAUDE.local.md) for a
 * remote device. The device names a file by its project-relative path; the
 * host resolves it against the saved project's own folder and the native
 * commands confine it there. Absolute host paths never leave the host.
 */

function projectRoot(context: TurnRunnerContext): string {
  const project = context.activeProject;
  if (!project?.path) throw new HostReadError("thread_unavailable", "Project instructions require a saved project.");
  return project.path;
}

/** The descriptor's path relative to the project, among the allowed names. */
function relativeInstructionPath(path: string): string {
  if (/[\\/]\.claude[\\/]CLAUDE\.md$/.test(path)) return ".claude/CLAUDE.md";
  return path.split(/[\\/]/).pop() ?? path;
}

function hostInstructionPath(root: string, relative: string): string {
  const separator = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return `${root.replace(/[\\/]+$/, "")}${separator}${relative.split("/").join(separator)}`;
}

export async function readRemoteInstructionFiles(context: TurnRunnerContext): Promise<WireParityRow[]> {
  const root = projectRoot(context);
  const files = await invoke<InstructionFileDescriptor[]>("instruction_files_discover_project", { projectPath: root });
  if (!Array.isArray(files)) throw new HostReadError("host_unavailable", "The project's instruction files couldn't be read.");
  return files.map((file, index) => ({
    id: `instruction-file-${index}`,
    name: file.name,
    family: file.provider,
    path: relativeInstructionPath(file.path),
    status: file.status,
    ...(typeof file.content === "string" ? { content: file.content } : {}),
    ...(file.revision ? { fileRevision: file.revision } : {}),
  }));
}

/** The journal treats any failure after dispatch as uncertain unless it is
 * marked definitive. Only the native "save uncertain" outcome is uncertain:
 * every other native refusal happens before the file is replaced. */
function definitive(code: string, message: string): HostReadError {
  return new HostReadError(code, `MYTHRA_REMOTE_REJECTED:${code}: ${message}`);
}

function refusal(reason: unknown): HostReadError {
  const message = typeof reason === "string" ? reason : reason instanceof Error ? reason.message : "";
  // The native grant recheck refused before writing (access changed meanwhile).
  const admitted = /^MYTHRA_REMOTE_REJECTED:([a-z_]+)/.exec(message);
  if (admitted) return definitive(admitted[1], "This device's access changed before the file was saved.");
  if (message.startsWith("PROJECT_INSTRUCTION_SAVE_UNCERTAIN:")) return new HostReadError("uncertain", message);
  if (message.startsWith("PROJECT_INSTRUCTION_CONFLICT:")) return definitive("stale_target", message);
  return definitive("invalid", message || "The instruction file couldn't be saved.");
}

/** The host path of one of the project's known instruction files. The native
 * commands compare against the canonical project folder, so a symlinked or
 * differently spelled saved path must not reach them as-is. CLAUDE.local.md
 * is always reported at the canonical root. */
async function hostFile(root: string, relative: string): Promise<string> {
  const discovered = await invoke<InstructionFileDescriptor[]>("instruction_files_discover_project", { projectPath: root });
  const local = Array.isArray(discovered) ? discovered.find((file) => /[\\/]CLAUDE\.local\.md$/.test(file.path)) : undefined;
  const canonicalRoot = local && local.status !== "invalidPath" ? local.path.replace(/[\\/]CLAUDE\.local\.md$/, "") : root;
  return hostInstructionPath(canonicalRoot, relative);
}

/** One file by its exact project-relative path, even when discovery would now
 * choose another (an emptied AGENTS.override.md beside AGENTS.md). A file
 * deleted meanwhile comes back with status "missing", so the editor offers Create. */
export async function readRemoteInstructionFile(args: Readonly<Record<string, unknown>>, context: TurnRunnerContext): Promise<WireParityRow[]> {
  const root = projectRoot(context);
  const provider = String(args.provider) as WireInstructionFamily;
  const relative = String(args.path);
  if (!REMOTE_INSTRUCTION_FILE_PATHS[provider]?.includes(relative)) throw new HostReadError("invalid", "This instruction file can't be read from another device.");
  const path = await hostFile(root, relative);
  let file: InstructionFileDescriptor;
  try { file = await invoke<InstructionFileDescriptor>("instruction_files_read_project_file", { projectPath: root, provider, path }); }
  catch { throw new HostReadError("host_unavailable", "The project's instruction file couldn't be read."); }
  return [{ id: "instruction-file-0", name: file.name, family: file.provider, path: relative, status: file.status,
    ...(typeof file.content === "string" ? { content: file.content } : {}), ...(file.revision ? { fileRevision: file.revision } : {}) }];
}

/** What the native write confirmed, without the host's absolute path. */
export interface RemoteInstructionReceipt { instructionPath: string; instructionRevision: string; instructionStatus: "ready" | "empty" }

/** Revision-checked save or exclusive create. Arguments were validated by the parity manifest. */
export async function writeRemoteInstructionFile(op: "projects.instructionFiles.save" | "projects.instructionFiles.create",
  args: Readonly<Record<string, unknown>>, context: TurnRunnerContext, assertAllowed: () => void,
  remoteStamp: ReturnType<typeof operationStamp>): Promise<{ state: "accepted" } & Partial<RemoteInstructionReceipt>> {
  const root = projectRoot(context);
  const provider = String(args.provider) as WireInstructionFamily;
  const relative = String(args.path);
  if (!REMOTE_INSTRUCTION_FILE_PATHS[provider]?.includes(relative) || typeof args.content !== "string"
    || (op === "projects.instructionFiles.save" && typeof args.expectedRevision !== "string")) {
    throw definitive("invalid", "This instruction file can't be changed from another device.");
  }
  const path = await hostFile(root, relative);
  // Checked here and again natively, after any wait behind another save.
  assertAllowed();
  let saved: InstructionFileDescriptor | null = null;
  try {
    saved = op === "projects.instructionFiles.save"
      ? await invoke<InstructionFileDescriptor>("instruction_files_save_project", { projectPath: root, provider, path, content: args.content,
        expectedRevision: String(args.expectedRevision), remoteStamp })
      : await invoke<InstructionFileDescriptor>("instruction_files_create_project", { projectPath: root, provider, path, content: args.content, remoteStamp });
  } catch (reason) {
    // The file was written but its confirmation read failed: the change is
    // reported as made, without a receipt, so the device asks for a reload.
    const message = reason instanceof Error ? reason.message : String(reason);
    if (message.startsWith("PROJECT_INSTRUCTION_SAVED_RELOAD:")) return { state: "accepted" };
    throw refusal(reason);
  }
  // Only a receipt for exactly this file and text is passed on.
  if (saved && saved.provider === provider && saved.content === args.content && saved.revision
    && (saved.status === "ready" || saved.status === "empty")) {
    return { state: "accepted", instructionPath: relative, instructionRevision: saved.revision, instructionStatus: saved.status };
  }
  return { state: "accepted" };
}

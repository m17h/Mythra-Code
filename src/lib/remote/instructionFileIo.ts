import type { InstructionFileDescriptor, ProjectInstructionFileIO } from "../instructionFiles";
import { hostProjectWrite, hostRead, hostRows } from "./remoteActions";
import type { RemoteWorkResult, WireInstructionFamily, WireInstructionFilePath, WireParityReadResult, WireParityRow } from "./wire";

/**
 * Project instruction files on another device, in the same shape the local
 * editor uses. `path` is project-relative (for example "AGENTS.md" or
 * ".claude/CLAUDE.md"); the host resolves it against its own project folder.
 *
 * It implements the editor's `ProjectInstructionFileIO` (with an empty
 * `root`, since paths are already relative), so the local project editor can
 * serve a remote host unchanged. Errors use the local prefixes:
 * `PROJECT_INSTRUCTION_CONFLICT:` (changed or created meanwhile; reload) and
 * `PROJECT_INSTRUCTION_SAVE_UNCERTAIN:` (the reply was lost; check first).
 */
export interface RemoteInstructionFileIo extends ProjectInstructionFileIO {
  /** The project's editable files, always codex, claude, then CLAUDE.local.md. Same as `discover`. */
  list(): Promise<InstructionFileDescriptor[]>;
  /** Exclusive create of AGENTS.md, CLAUDE.md or CLAUDE.local.md. */
  create(provider: InstructionFileDescriptor["provider"], path: string, content: string): Promise<InstructionFileDescriptor>;
}

const STATUSES = new Set<InstructionFileDescriptor["status"]>(["ready", "missing", "empty", "unreadable", "tooLarge", "invalidUtf8", "invalidPath", "outsideProject", "notRegularFile"]);

function descriptor(row: WireParityRow): InstructionFileDescriptor | null {
  if ((row.family !== "codex" && row.family !== "claude") || typeof row.path !== "string") return null;
  const status = STATUSES.has(row.status as InstructionFileDescriptor["status"]) ? row.status as InstructionFileDescriptor["status"] : "unreadable";
  return {
    provider: row.family,
    scope: "project",
    importedBy: null,
    path: row.path,
    name: row.name || row.path.split("/").pop() || row.path,
    content: typeof row.content === "string" ? row.content : null,
    status,
    error: null,
    revision: row.fileRevision ?? null,
  };
}

const samePath = (file: InstructionFileDescriptor, provider: WireInstructionFamily, path: string) => file.provider === provider && file.path === path;

export function remoteInstructionFileIo(device: string, workspaceId: string, name = "the other device"): RemoteInstructionFileIo {
  const list = async () => hostRows(await hostRead<WireParityReadResult>(device, "projects.instructionFiles.read", { workspaceId }))
    .flatMap((row) => { const file = descriptor(row); return file ? [file] : []; });
  // The exact file, even when discovery now picks another one (an emptied
  // AGENTS.override.md beside AGENTS.md).
  const reread = async (provider: WireInstructionFamily, path: string): Promise<InstructionFileDescriptor> => {
    const rows = hostRows(await hostRead<WireParityReadResult>(device, "projects.instructionFiles.readFile", { workspaceId, provider, path }));
    const found = rows.map(descriptor).find((file): file is InstructionFileDescriptor => Boolean(file && samePath(file, provider, path)));
    return found ?? { provider, scope: "project", importedBy: null, path, name: path.split("/").pop() || path, content: null, status: "missing", error: null, revision: null };
  };
  /** The host's receipt for this exact write, or a "saved, reload" outcome:
   * an acknowledged write is never turned into an error by a second read. */
  const write = async (op: string, args: { provider: WireInstructionFamily; path: string; content: string; expectedRevision?: string }): Promise<InstructionFileDescriptor> => {
    const outcome = await hostProjectWrite(device, name, workspaceId, op, { ...args, path: args.path as WireInstructionFilePath });
    if (outcome.ok) {
      const receipt = outcome.result as Partial<RemoteWorkResult> | undefined;
      if (receipt?.instructionPath !== args.path || typeof receipt.instructionRevision !== "string"
        || (receipt.instructionStatus !== "ready" && receipt.instructionStatus !== "empty")) {
        throw new Error(`PROJECT_INSTRUCTION_SAVED_RELOAD: ${args.path} was saved on ${name}, but its new revision wasn't confirmed.`);
      }
      return { provider: args.provider, scope: "project", importedBy: null, path: args.path, name: args.path,
        content: args.content, status: receipt.instructionStatus, error: null, revision: receipt.instructionRevision };
    }
    if (outcome.code === "stale_target") {
      throw new Error(`PROJECT_INSTRUCTION_CONFLICT: ${args.path} changed on ${name}. Reload it before saving again.`);
    }
    if (outcome.unknown) throw new Error(`PROJECT_INSTRUCTION_SAVE_UNCERTAIN: ${outcome.message}`);
    throw new Error(outcome.message || `${name} couldn't save ${args.path}.`);
  };
  return {
    key: `remote:${device}:project:${workspaceId}`,
    root: "",
    list,
    discover: list,
    read: (file) => reread(file.provider, file.path),
    async save(file, content) {
      // Only a file read with a revision can be replaced; a missing one is created instead.
      if (!file.revision) throw new Error(`PROJECT_INSTRUCTION_CONFLICT: ${file.path} needs to be reloaded from ${name} before saving.`);
      return write("projects.instructionFiles.save", { provider: file.provider, path: file.path, content, expectedRevision: file.revision });
    },
    async create(provider, path, content) {
      return write("projects.instructionFiles.create", { provider, path, content });
    },
  };
}

// What the importer reads out of a copy of 1.x's database: plain data, so it crosses the worker
// boundary as is. 1.x's own ids are the source keys the engine records, so a second run never
// brings anything in twice.

/** 1.x's providers, as it stored them (`Thread.modelProvider`, lowercased). */
export type V1Provider = "openai" | "openrouter" | "lmstudio" | "claude" | "cursor";

/** The two providers whose history 1.x kept in its own database (`local_transcript_*`). */
export type V1TranscriptProvider = "claude" | "cursor";

export interface V1Project {
  /** 1.x's project id. */
  key: string;
  name: string;
  /** The folder, as 1.x stored it. */
  path: string;
  pinned: boolean;
}

export interface V1Thread {
  /** 1.x's thread id; for a Claude thread it is also Claude's session id. */
  key: string;
  /** The project it belongs to, or null for a 1.x chat. */
  projectKey: string | null;
  /** 1.x's name for it, or null when it had none. */
  title: string | null;
  preview: string;
  provider: V1Provider | null;
  model: string | null;
  archived: boolean;
  pinned: boolean;
  /** Last activity, ISO; null when 1.x didn't record it. */
  updatedAt: string | null;
  /** It ran in the project's own folder (not a 1.x worktree, not a chat). */
  inProjectFolder: boolean;
  /** 1.x kept its history in its own database; null when it stayed with the provider. */
  transcript: V1TranscriptProvider | null;
}

/** Why something in 1.x doesn't come over. */
export type V1SkipReason =
  /** A sub-agent's thread; 1.x showed it inside its parent. */
  | "subagent"
  /** It ran in a folder that isn't one of 1.x's projects. */
  | "noProject"
  /** 1.x's record of it couldn't be read. */
  | "unreadable";

export interface V1Skip {
  kind: "project" | "thread";
  key: string;
  reason: V1SkipReason;
}

/** What 1.x had that the import never brings over (PLAN.md §4), with a count where 1.x kept one. */
export type V1LeftBehindKind =
  | "schedules"
  | "workflows"
  | "checkpoints"
  | "worktrees"
  | "runCommands"
  | "customAgents"
  | "queuedMessages"
  | "drafts";

export interface V1LeftBehind {
  what: V1LeftBehindKind;
  count: number;
}

export interface V1Index {
  projects: V1Project[];
  threads: V1Thread[];
  skipped: V1Skip[];
  leftBehind: V1LeftBehind[];
}

/** 1.x's `agent` activities were sub-agent calls whose threads stay behind: plain work items. */
export type V1ToolKind = "command" | "edit" | "other";
export type V1EntryStatus = "done" | "failed" | "cancelled";

/**
 * One timeline entry of a 1.x transcript, in 2.0's terms; the order is the timeline's. `turnMs` is
 * how long the turn it ended took, where 1.x recorded that.
 */
export type V1Entry = (
  | { kind: "user"; key: string; text: string; images: number }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "reasoning"; key: string; text: string }
  | {
      kind: "tool";
      key: string;
      tool: V1ToolKind;
      title: string;
      detail: string | null;
      status: V1EntryStatus;
    }
  | { kind: "note"; key: string; text: string }
) & { turnMs?: number };

export interface V1Transcript {
  entries: V1Entry[];
  /** Entries 1.x stored in a shape this reader doesn't know; left out. */
  dropped: number;
}

// Findings on an attempt's diff, and what the full Receipt asks for (M4.5, protocol.md §5.4a).
// Findings aren't aggregates: these commands say what a finding should be, so they carry no revision.
import { z } from "zod";
import {
  AttemptTotals,
  DiffSide,
  FINDING_BODY_MAX,
  FindingSeverity,
  RequestChangesPreview,
} from "../entities/index.ts";
import { FindingId, ReceiptId, TaskId, ThreadId } from "../ids.ts";
import { Empty } from "../primitives.ts";
import { command, none, query } from "./define.ts";

export const findingCommands = {
  /**
   * The user's note on lines of the diff they're looking at: `receiptId` says which one, so a run
   * that ended meanwhile doesn't lose it (the engine follows the lines to the newest). Refused for
   * an agent, whatever its scopes. INVALID_PARAMS when that diff doesn't show the lines.
   */
  "findings.add": command(
    "send",
    none,
    z.object({
      threadId: ThreadId,
      receiptId: ReceiptId,
      path: z.string().min(1),
      side: DiffSide,
      startLine: z.int().positive(),
      endLine: z.int().positive(),
      severity: FindingSeverity,
      body: z.string().min(1).max(FINDING_BODY_MAX),
    }),
    z.object({ findingId: FindingId }),
    "M4",
  ),
  /** The user's word that it's dealt with. Request changes leaves it out from then on. */
  "findings.resolve": command("send", none, z.object({ findingId: FindingId }), Empty, "M4"),
  /** Open again, with its lines followed to the attempt's newest Receipt. */
  "findings.reopen": command("send", none, z.object({ findingId: FindingId }), Empty, "M4"),
} as const;

export const findingQueries = {
  /** The message Request changes starts from: open findings and failing done criteria. */
  "attempt.changesPreview": query(z.object({ threadId: ThreadId }), RequestChangesPreview, "M4"),
  /** How long each attempt at a task ran and what it used, in the order they were started. */
  "attempt.totals": query(
    z.object({ taskId: TaskId }),
    z.object({ attempts: z.array(AttemptTotals) }),
    "M4",
  ),
} as const;

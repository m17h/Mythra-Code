// Queries: plain params, side-effect free, safe to retry (protocol.md §4.4).
import { z } from "zod";
import {
  AgentContext,
  BindingInput,
  CheckDraft,
  Checkout,
  CheckRun,
  ContextPreview,
  Criterion,
  CriterionEvaluation,
  CriterionVersion,
  DiffScope,
  DiffSummary,
  FILE_LOCATE_LIMITS,
  FILE_SEARCH_LIMITS,
  FileDiff,
  FileSearchResult,
  FollowUp,
  FollowUpStatus,
  HandoffPreview,
  Item,
  LandPreview,
  LocatedFile,
  MESSAGE_SEARCH_LIMITS,
  MessageSearchResult,
  ModelInfo,
  ProjectGitState,
  PullRequestInfo,
  Receipt,
  RemoteStatus,
  Request,
  RunCommandDraft,
  Thread,
  Turn,
  UndoPreview,
  UsageHistory,
  UsageHistoryQuery,
  UsageQuery,
  UsageRow,
  VoiceProviderId,
} from "../entities/index.ts";
import {
  CheckRunId,
  CriterionId,
  ItemId,
  OutputId,
  ProjectId,
  ReceiptId,
  ThreadId,
  TurnId,
} from "../ids.ts";
import { Count, Empty, GitOid, ProviderId, Sha256Hex } from "../primitives.ts";
import { SubCloseParams, SubOpenParams, SubOpenResult } from "../subscriptions.ts";
import { MiB, query } from "./define.ts";

const fileQuery = {
  query: z.string().max(FILE_SEARCH_LIMITS.queryChars),
  /** Default `FILE_SEARCH_LIMITS.defaultResults`. */
  limit: z.int().min(1).max(FILE_SEARCH_LIMITS.results).optional(),
};

export const queries = {
  "sub.open": query(SubOpenParams, SubOpenResult),
  "sub.close": query(SubCloseParams, Empty),
  "thread.items": query(
    z.object({
      threadId: ThreadId,
      beforeSeq: Count.optional(),
      afterSeq: Count.optional(),
      /** Default 100. */
      limit: z.int().min(1).max(200).optional(),
      /** Only these, wherever they are in the thread; the rest is then ignored. */
      itemIds: z.array(ItemId).min(1).max(20).optional(),
    }),
    z.object({
      items: z.array(Item),
      hasMore: z.boolean(),
      /** The turns of `items`, newest first up to 1 MiB, in order. Absent from an older engine. */
      turns: z.array(Turn).optional(),
    }),
  ),
  "thread.turns": query(
    z.object({
      threadId: ThreadId,
      beforeSeq: Count.optional(),
      limit: z.int().min(1).max(100).optional(),
    }),
    z.object({ turns: z.array(Turn), hasMore: z.boolean() }),
  ),
  "threads.list": query(
    z.object({
      projectId: ProjectId.optional(),
      archived: z.boolean().optional(),
      cursor: z.string().optional(),
      limit: z.int().min(1).max(200).optional(),
    }),
    z.object({ threads: z.array(Thread), cursor: z.string().optional() }),
  ),
  "diff.summary": query(z.object({ threadId: ThreadId, scope: DiffScope }), DiffSummary),
  /** At most 2 MiB; otherwise `truncated: true`. */
  "diff.file": query(
    z.object({
      threadId: ThreadId,
      scope: DiffScope,
      path: z.string().min(1),
      /** Where a renamed file was (`DiffFileEntry.from`): the patch then says only what changed. */
      from: z.string().min(1).optional(),
      /** Default 3. */
      contextLines: Count.optional(),
    }),
    FileDiff,
  ),
  "receipt.get": query(
    z.object({ receiptId: ReceiptId }),
    z.object({ receipt: Receipt, checkRuns: z.array(CheckRun) }),
  ),
  /** Follow-ups across threads, newest first: the Desk's list (followups.md §4). */
  "followUp.list": query(
    z.object({
      projectId: ProjectId.optional(),
      /** Default: the open ones (`waiting` and `fired`). */
      statuses: z.array(FollowUpStatus).min(1).optional(),
      /** Default 100. */
      limit: z.int().min(1).max(500).optional(),
    }),
    z.object({ followUps: z.array(FollowUp) }),
  ),
  /**
   * Requests routed to a parent agent (decisions/0006), any state, oldest first: those a thread's
   * sub-agents sent it, or, for a sub-agent's own thread, those it sent. Read-only (M3.12).
   */
  "child.requests": query(
    z.object({ threadId: ThreadId, limit: z.int().min(1).max(500).optional() }),
    z.object({ requests: z.array(Request) }),
  ),
  "receipt.list": query(
    z.object({ threadId: ThreadId, limit: z.int().min(1).optional() }),
    z.object({ receipts: z.array(Receipt) }),
  ),
  /**
   * Run commands the project's files point to, best first (package.json scripts, Cargo, Python…).
   * Reads files only, in `threadId`'s checkout when given: nothing runs, no model is asked.
   */
  "runConfig.suggest": query(
    z.object({ projectId: ProjectId, threadId: ThreadId.optional() }),
    z.object({
      suggestions: z.array(RunCommandDraft.extend({ reason: z.string() })),
    }),
  ),
  "checks.suggest": query(
    z.object({ projectId: ProjectId }),
    z.object({ suggestions: z.array(CheckDraft) }),
  ),
  "checkRun.get": query(z.object({ checkRunId: CheckRunId }), z.object({ checkRun: CheckRun })),
  "output.read": query(
    z.object({ outputId: OutputId, offset: Count, length: z.int().min(1).max(MiB) }),
    z.object({ data: z.string(), offset: Count, eof: z.boolean() }),
  ),
  "blob.read": query(
    z.object({
      digest: Sha256Hex,
      offset: Count.optional(),
      length: z
        .int()
        .min(1)
        .max(4 * MiB)
        .optional(),
    }),
    z.object({ dataBase64: z.base64(), size: Count, mime: z.string() }),
  ),
  "checkout.list": query(
    z.object({ projectId: ProjectId }),
    z.object({ checkouts: z.array(Checkout) }),
  ),
  /**
   * The tree of the attempt's files as they are now, which is what a sign-off or an override is
   * bound to (M4.1). Null without a Git checkout, or when it can't be read.
   */
  "checkout.liveTree": query(
    z.object({ threadId: ThreadId }),
    z.object({ tree: GitOid.nullable() }),
    "M4",
  ),
  /**
   * Everything a done criterion has said and every verdict on it, newest first: revoked and stale
   * ones too, and a removed criterion's.
   */
  "criteria.history": query(
    z.object({
      criterionId: CriterionId,
      /** Verdicts on this attempt only. */
      threadId: ThreadId.optional(),
      /** Default 50. */
      limit: z.int().min(1).max(200).optional(),
    }),
    z.object({
      criterion: Criterion,
      versions: z.array(CriterionVersion),
      evaluations: z.array(CriterionEvaluation),
    }),
    "M4",
  ),
  "handoff.preview": query(
    z.object({
      sourceThreadId: ThreadId,
      target: BindingInput,
      excerptItemIds: z.array(ItemId).optional(),
    }),
    HandoffPreview,
  ),
  /**
   * The files a message can mention (decisions/0010, M3.29), best match first: in the folder the
   * thread works in, or what a new thread of the project starts with (in Git, its tracked files).
   * Git's ignore rules apply, and never a file whose real path is outside the folder.
   */
  /** The project's branches, and what's uncommitted in its folder. Every list is empty for a plain folder. */
  "project.gitState": query(z.object({ projectId: ProjectId }), ProjectGitState),
  "files.search": query(
    z.union([
      z.object({ threadId: ThreadId, ...fileQuery }),
      z.object({ projectId: ProjectId, ...fileQuery }),
    ]),
    FileSearchResult,
  ),
  /**
   * Which of these paths, as an agent wrote them, exist in the thread's checkout or project folder.
   * A relative path resolves against the checkout. The rest are left out, without saying why.
   */
  "files.locate": query(
    z.object({
      threadId: ThreadId,
      paths: z
        .array(z.string().min(1).max(FILE_LOCATE_LIMITS.pathChars))
        .min(1)
        .max(FILE_LOCATE_LIMITS.paths),
    }),
    z.object({ files: z.array(LocatedFile) }),
  ),
  /**
   * Messages with these words, best match first: what you wrote and what agents replied, in threads
   * that aren't archived. Every word has to be there, as the start of one ("rout" finds "router");
   * words in double quotes have to be there as they are. Nothing in the query is an error.
   */
  "messages.search": query(
    z.object({
      query: z.string().max(MESSAGE_SEARCH_LIMITS.queryChars),
      /** Default `MESSAGE_SEARCH_LIMITS.defaultResults`. */
      limit: z.int().min(1).max(MESSAGE_SEARCH_LIMITS.results).optional(),
    }),
    MessageSearchResult,
  ),
  /** What `turn.undo` would do for this turn right now (decisions/0010). */
  "undo.preview": query(z.object({ threadId: ThreadId, turnId: TurnId }), UndoPreview),
  /** What `land.start` would do for this kept attempt right now (protocol.md §6 "Land"). */
  "land.preview": query(z.object({ threadId: ThreadId }), LandPreview),
  /** The attempt's pull request as GitHub has it now, and whether it can be merged. */
  "land.pullRequest": query(z.object({ threadId: ThreadId }), PullRequestInfo),
  /** How the branch in the project folder compares with its remote. Asks the remote; changes nothing. */
  "git.remote": query(z.object({ projectId: ProjectId }), RemoteStatus),
  "relay.preview": query(
    z.union([
      z.object({ threadId: ThreadId }),
      z.object({ projectId: ProjectId, provider: ProviderId, isolated: z.boolean().optional() }),
    ]),
    ContextPreview,
  ),
  /**
   * What this thread's agent was given when its session opened (instructions, skills, Mythra's
   * tools, sub-agent guidance, MCP servers, access and model), each layer marked with how the next
   * run's would differ (M3.6).
   */
  "thread.agentContext": query(z.object({ threadId: ThreadId }), AgentContext),
  "providers.models": query(
    z.object({ provider: ProviderId }),
    z.object({ models: z.array(ModelInfo) }),
  ),
  /**
   * Who can write generated titles (M3.22): each ready provider that offers a read-only mode, its
   * models, and its cheapest known one (`suggested`). `automatic` is who writes titles while the
   * user hasn't chosen (decisions/0017, 9): the newest GPT Luna, else the newest Claude Haiku, else
   * null, and then no titles are written. Ask again when a provider is reported again.
   */
  "titles.models": query(
    Empty,
    z.object({
      providers: z.array(
        z.object({
          provider: ProviderId,
          models: z.array(ModelInfo),
          suggested: z.string().nullable(),
        }),
      ),
      automatic: z.object({ provider: ProviderId, model: z.string() }).nullable(),
    }),
  ),
  "usage.query": query(
    UsageQuery,
    z.object({ rows: z.array(UsageRow), pricingTableDate: z.string() }),
  ),
  /** Needs the `usageHistory` capability (decisions/0012). */
  "usage.history": query(UsageHistoryQuery, UsageHistory),
  "voice.status": query(
    Empty,
    z.object({ configured: z.boolean(), provider: VoiceProviderId.optional() }),
  ),
} as const;

// Codex server requests to normalized approval and question requests, and answers back to the
// response shape each method expects. Methods not listed here are refused with an error reply.
import { type EventOf, grantKey, type ProviderAnswer, ProviderError } from "@mythra/provider-kit";
import { typedArgv, typedCommand } from "./command.ts";
import type { RequestId } from "./generated/index.ts";
import { displayCommand } from "./items.ts";
import { isObject, type JsonObject, str } from "./wire.ts";

type Opened = EventOf<"request.opened">;
type Option = Opened["options"][number];

export interface PendingRequest {
  requestId: string;
  rawId: RequestId;
  method: string;
  /** Option id → the exact value Codex expects back for it. */
  decisions: Map<string, unknown>;
  /** Question id → option id → label. */
  questions: Map<string, Map<string, string>>;
  legacy: boolean;
  /**
   * What "Allow for this session" covers, as grant keys: all of them must be allowed before a
   * request is answered without the user. Absent: it's always asked. quirk: CODEX-083
   */
  grants?: string[];
  /** It asks about an MCP tool, and Codex won't remember "for this session" itself. */
  forgets?: true;
}

export interface MappedRequest {
  opened: Opened;
  pending: PendingRequest;
}

/** Request ids are scoped to one runtime instance, which restarts reuse. quirk: CODEX-009 */
export function requestKey(generation: number, id: RequestId): string {
  return `r${generation}-${String(id)}`;
}

const LABELS: Record<string, [string, Option["kind"]]> = {
  accept: ["Allow once", "allow"],
  acceptForSession: ["Allow for this session", "allowSession"],
  decline: ["Deny", "deny"],
  cancel: ["Deny and stop", "deny"],
};

/**
 * The choices for a command approval. Codex's own option objects are echoed unchanged. "Always
 * allow" saves a rule in Codex's own rules, which the user's terminal Codex reads too, so the
 * label says so. Options whose scope can't be described exactly are dropped: session-wide network
 * approval is keyed by more than the request shows. quirk: CODEX-040
 */
function commandDecisions(p: JsonObject, network: boolean): [Option, unknown][] {
  const proposed = isObject(p.proposedExecpolicyAmendment) ? p.proposedExecpolicyAmendment : null;
  const available = Array.isArray(p.availableDecisions)
    ? p.availableDecisions
    : [
        "accept",
        "acceptForSession",
        ...(proposed
          ? [{ acceptWithExecpolicyAmendment: { execpolicy_amendment: proposed } }]
          : []),
        "decline",
        "cancel",
      ];
  const out: [Option, unknown][] = [];
  for (const d of available) {
    if (typeof d === "string") {
      const l = LABELS[d];
      if (!l || (network && d === "acceptForSession")) continue;
      out.push([{ id: d, label: l[0], kind: l[1] }, d]);
    } else if (isObject(d) && isObject(d.acceptWithExecpolicyAmendment)) {
      const amend = d.acceptWithExecpolicyAmendment.execpolicy_amendment;
      const prefix = Array.isArray(amend) ? amend.join(" ") : JSON.stringify(amend);
      const label = `Always allow "${prefix}" (saved to Codex's own rules; your terminal Codex uses them too)`;
      out.push([{ id: "execpolicy", label, kind: "other" }, d]);
    }
  }
  return out;
}

const LEGACY: [Option, unknown][] = [
  [{ id: "accept", label: "Allow once", kind: "allow" }, "approved"],
  [
    { id: "acceptForSession", label: "Allow for this session", kind: "allowSession" },
    "approved_for_session",
  ],
  [
    { id: "decline", label: "Deny", kind: "deny" },
    { denied: { rejection: "Denied in Mythra Code." } },
  ],
  [{ id: "cancel", label: "Deny and stop", kind: "deny" }, "abort"],
];

/**
 * The answers to Codex's question before it uses an MCP tool. Two of its own aren't offered: "always"
 * is saved in the user's config.toml, which a thread never changes, and "cancel" doesn't stop the
 * turn as it does for a command, so it's only another Deny.
 * quirk: CODEX-005, CODEX-070
 */
const TOOL_ANSWERS: Record<string, JsonObject> = {
  accept: { action: "accept", content: {}, _meta: null },
  acceptForSession: { action: "accept", content: {}, _meta: { persist: "session" } },
  decline: { action: "decline", content: null, _meta: null },
};
const TOOL_QUESTION = "mcpServer/elicitation/request";
const TOOL_INPUT = 1_000;

/**
 * Which tool a question is about, told apart as Codex does it: the same tool of another ChatGPT app
 * or of another account in it is another tool. Nothing for an app Codex doesn't name.
 */
function toolKey(server: string | undefined, meta: JsonObject): string | undefined {
  const { tool_name: tool, connector_id: app, link_id: account } = meta;
  if (!tool || (server === "codex_apps" && !app)) return undefined;
  return JSON.stringify([server, app, account, tool]);
}

/**
 * What Codex remembers when a command is allowed for the session: that command in that folder, with
 * what it may reach. It doesn't say which runs would leave the sandbox, only gives a reason then, so
 * one with a reason and one without are two. Anything but a plain command is always asked.
 * quirk: CODEX-083
 */
function commandGrants(p: JsonObject, network: boolean): string[] | undefined {
  const plain = (p.kind ?? "command") === "command" && !p.approvalId && !network;
  if (!plain || !str(p.command) || !str(p.cwd)) return undefined;
  const { command, cwd, environmentId = null, additionalPermissions = null } = p;
  return [grantKey("command", command, cwd, environmentId, additionalPermissions, !!str(p.reason))];
}

/** What a tool would get, on one line. A long input is cut, and says by how much. */
function toolInput(params: JsonObject): string {
  const text = JSON.stringify(params);
  const more = text.length - TOOL_INPUT;
  return more > 0
    ? `Input: ${text.slice(0, TOOL_INPUT)}… (${more} more characters)`
    : `Input: ${text}`;
}

function approval(
  base: Omit<PendingRequest, "decisions" | "questions">,
  prompt: Extract<Opened["prompt"], { kind: "approval" }>,
  choices: [Option, unknown][],
): MappedRequest {
  return {
    opened: {
      type: "request.opened",
      requestId: base.requestId,
      prompt,
      options: choices.map((c) => c[0]),
    },
    pending: {
      ...base,
      decisions: new Map(choices.map(([o, v]) => [o.id, v])),
      questions: new Map(),
    },
  };
}

/**
 * Maps a server request, or returns null when Mythra can't represent it (the caller refuses it
 * with an error reply). `paths` gives the files of a fileChange item seen earlier.
 */
export function mapServerRequest(
  generation: number,
  id: RequestId,
  method: string,
  p: JsonObject,
  paths: (itemId: string) => string[] | undefined,
): MappedRequest | null {
  const base = { requestId: requestKey(generation, id), rawId: id, method, legacy: false };
  const opt = <T>(v: T | undefined) => (v === undefined ? {} : v);
  switch (method) {
    case "item/commandExecution/requestApproval": {
      const network = isObject(p.networkApprovalContext);
      const grants = commandGrants(p, network);
      const command = str(p.command);
      const cwd = str(p.cwd);
      const reason = str(p.reason);
      return approval(
        { ...base, ...opt(grants && { grants }) },
        {
          kind: "approval",
          action: network ? "network" : "command",
          title: command
            ? `Run ${displayCommand(p)}?`
            : network
              ? "Allow network access?"
              : "Run a command?",
          ...opt(reason && { detail: reason }),
          // As typed, not as Codex quotes it for a POSIX shell (quirk: CODEX-059).
          ...opt(command && { command: typedCommand(command) }),
          ...opt(cwd && { cwd }),
        },
        commandDecisions(p, network),
      );
    }
    case "item/fileChange/requestApproval": {
      const grantRoot = str(p.grantRoot);
      const reason = str(p.reason);
      const files = paths(str(p.itemId) ?? "");
      // Codex remembers each file. A folder it asks for (`grantRoot`) is always asked.
      // quirk: CODEX-083
      const exact =
        !grantRoot && files?.every((f) => /^([a-z]:)?[\\/]/i.test(f)) ? files : undefined;
      const grants = exact?.map((f) => grantKey("file", f));
      return approval(
        { ...base, ...opt(grants && { grants }) },
        {
          kind: "approval",
          action: grantRoot ? "outsideCheckout" : "fileChange",
          title: grantRoot ? `Allow writes under ${grantRoot}?` : "Apply these file changes?",
          ...opt(reason && { detail: reason }),
          ...opt(files && files.length > 0 && { paths: files }),
        },
        ["accept", "acceptForSession", "decline", "cancel"].map((d) => {
          const [label, kind] = LABELS[d] as [string, Option["kind"]];
          return [{ id: d, label, kind }, d] as [Option, unknown];
        }),
      );
    }
    case TOOL_QUESTION: {
      // What an MCP server itself asks the user (a form, a link) can't be shown: it's refused.
      const meta = isObject(p._meta) ? p._meta : {};
      if (meta.codex_approval_kind !== "mcp_tool_call") return null;
      // Told to ask about every use, Codex offers to remember nothing: the session does it then.
      // quirk: CODEX-072
      const codexRemembers = [meta.persist].flat().includes("session");
      const tool = toolKey(str(p.serverName), meta);
      const grants = tool === undefined ? undefined : [grantKey("tool", tool)];
      const params = isObject(meta.tool_params) ? meta.tool_params : {};
      return approval(
        { ...base, ...opt(grants && { grants }), ...(codexRemembers ? {} : { forgets: true }) },
        {
          kind: "approval",
          action: "mcpTool",
          title: str(p.message) ?? `Use a tool of the ${str(p.serverName)} MCP server?`,
          ...opt(Object.keys(params).length > 0 && { detail: toolInput(params) }),
        },
        Object.entries(TOOL_ANSWERS)
          .filter(([id]) => codexRemembers || grants || id !== "acceptForSession")
          .map(([id, answer]) => {
            const [label, kind] = LABELS[id] as [string, Option["kind"]];
            return [{ id, label, kind }, answer] as [Option, unknown];
          }),
      );
    }
    case "execCommandApproval":
    case "applyPatchApproval": {
      const argv = Array.isArray(p.command) ? p.command.map(String) : undefined;
      const cmd = argv && typedArgv(argv);
      const cwd = str(p.cwd);
      const reason = str(p.reason);
      return approval(
        { ...base, legacy: true },
        {
          kind: "approval",
          action: method === "execCommandApproval" ? "command" : "fileChange",
          title: cmd ? `Run ${cmd}?` : "Apply these file changes?",
          ...opt(reason && { detail: reason }),
          ...opt(cmd && { command: cmd }),
          ...opt(cwd && { cwd }),
        },
        LEGACY,
      );
    }
    case "item/tool/requestUserInput": {
      const qs = Array.isArray(p.questions) ? p.questions.filter(isObject) : [];
      const questions = new Map<string, Map<string, string>>();
      const prompt = qs.map((q, qi) => {
        const qid = str(q.id) ?? `q${qi}`;
        const opts = Array.isArray(q.options) ? q.options.filter(isObject) : [];
        const labels = new Map(opts.map((o, i) => [`o${i}`, str(o.label) ?? `Option ${i + 1}`]));
        questions.set(qid, labels);
        const header = str(q.header);
        const text = str(q.question) ?? "";
        return {
          id: qid,
          ...opt(header && header !== text && { header }),
          text,
          ...(opts.length > 0 && {
            options: opts.map((o, i) => ({
              id: `o${i}`,
              label: str(o.label) ?? `Option ${i + 1}`,
              ...opt(str(o.description) && { description: str(o.description) as string }),
            })),
          }),
          multiSelect: false,
          allowText: q.isOther === true || opts.length === 0,
        };
      });
      return {
        opened: {
          type: "request.opened",
          requestId: base.requestId,
          prompt: { kind: "question", questions: prompt },
          options: [],
        },
        pending: { ...base, decisions: new Map(), questions },
      };
    }
    default:
      return null;
  }
}

const SKIPPED =
  "The user skipped this question. Go on with your best judgement and say what you assumed.";

/** The JSON result Codex expects for an answer. Throws `protocol` for an answer it can't take. */
export function responseFor(pending: PendingRequest, answer: ProviderAnswer): unknown {
  if (answer.kind === "approval") {
    if (!pending.decisions.has(answer.optionId)) {
      throw new ProviderError("protocol", `option "${answer.optionId}" wasn't offered`);
    }
    const decision = pending.decisions.get(answer.optionId);
    return pending.method === TOOL_QUESTION ? decision : { decision };
  }
  if (answer.kind === "question") {
    const answers: Record<string, { answers: string[] }> = {};
    if (answer.answers.length === 0) {
      for (const id of pending.questions.keys()) answers[id] = { answers: [SKIPPED] };
    }
    for (const a of answer.answers) {
      const labels = pending.questions.get(a.questionId);
      const picked = a.optionIds.flatMap((id) => {
        const l = labels?.get(id);
        return l === undefined ? [] : [l];
      });
      if (a.text !== undefined && a.text !== "") picked.push(a.text);
      answers[a.questionId] = { answers: picked };
    }
    return { answers };
  }
  throw new ProviderError(
    "protocol",
    `Codex requests take approvals or answers, not ${answer.kind}`,
  );
}

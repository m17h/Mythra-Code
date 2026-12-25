// The hand-off briefing (product.md §2.12): Markdown rendered from the source's facts in a fixed
// order, sorted by code unit, with no clock and no locale, so the same facts give byte-identical
// text. Every part has a bound, and whatever is cut says how much.
import type { HandoffSectionId, Item, QueueEntry, Request } from "@mythra/protocol";
import { messageText } from "@mythra/provider-kit";
import type { Standing } from "../criteria/read.ts";
import type { CheckFact, RunFact, SourceFacts } from "./facts.ts";

/** The whole briefing but its queued messages, in UTF-16 code units (about 6k tokens). */
export const MAX_BRIEFING = 24_000;
const MAX_GOAL = 6_000;
const MAX_CRITERIA = 30;
const MAX_LINE = 500;
const MAX_INPUT_LINE = 160;
const MAX_FILES = 80;
const MAX_CHECKS = 30;
const MAX_LIST = 10;
const MAX_SUMMARY = 2_000;
const MAX_MESSAGE = 2_000;
/** All the queued messages together: they're the user's words, so they're whole or not there. */
export const MAX_QUEUED = 12_000;
const MAX_EXCERPT = 2_000;

export interface Briefing {
  text: string;
  sections: { id: HandoffSectionId; title: string; included: boolean }[];
}

const SECTIONS: readonly [HandoffSectionId, string][] = [
  ["request", "Goal"],
  ["criteria", "Done when"],
  ["progress", "What was done"],
  ["changes", "Files changed"],
  ["checks", "Checks"],
  ["report", "From the agent"],
  ["state", "Current state"],
  ["openQuestions", "Open questions"],
  ["excerpts", "Excerpts"],
  ["snapshot", "Snapshot"],
];

export function renderBriefing(f: SourceFacts): Briefing {
  const body: Record<HandoffSectionId, string[] | null> = {
    request: goal(f),
    criteria: criteriaLines(f.criteria),
    progress: progress(f),
    changes: changes(f),
    checks: checks(f.checks),
    report: fromAgent(f),
    state: state(f),
    openQuestions: openQuestions(f.unanswered),
    excerpts: excerpts(f),
    snapshot: [
      f.tree
        ? `Mythra's record of the checkout when this briefing was written: tree ${f.tree}.`
        : "The previous thread has no Git checkout, so there's no snapshot.",
    ],
  };
  const b = f.view.thread.binding;
  const parts = [
    "# Hand-off briefing",
    `You're continuing a task that another agent (${b.provider} · ${b.model}) started in Mythra Code. Mythra wrote this briefing from its own records: the request, the runs, the files in the checkout and the checks it ran itself. Anything under "Agent says" is the previous agent's own claim, which Mythra hasn't verified. Read the code before you rely on any of it.`,
  ];
  const sections = SECTIONS.map(([id, title]) => {
    const lines = body[id];
    if (lines) parts.push(`## ${title}\n\n${lines.join("\n")}`);
    return { id, title, included: lines !== null };
  });
  const text = `${parts.join("\n\n")}\n`;
  const max = MAX_BRIEFING + queuedLines(f.view.queue).join("\n").length;
  if (text.length <= max) return { text, sections };
  const end = safeEnd(text, max);
  const cut = `${text.slice(0, end)}\n\n… [Briefing cut at ${max} characters; ${text.length - end} more left out.]\n`;
  return { text: cut, sections };
}

function goal(f: SourceFacts): string[] {
  const request = f.task?.request.text.trim() || f.firstInput?.trim() || "";
  return [request ? clip(request, MAX_GOAL) : "(No request was recorded.)"];
}

/** The done criteria and where each stands, for an agent to read; null without any. */
export function criteriaLines(all: readonly Standing[]): string[] | null {
  if (all.length === 0) return null;
  return list(
    all.map((s) => {
      const { kind, text } = s.criterion;
      return `- (${kind}, ${standing(s)}) ${clip(oneLine(text), MAX_LINE)}`;
    }),
    MAX_CRITERIA,
    "criteria",
  );
}

/** Only what's met is done; a failure the user accepted still says that it fails. */
function standing({ verdict, met }: Standing): string {
  if (met) return verdict?.status === "signedOff" ? "signed off by the user" : "passed";
  if (verdict?.freshness.state !== "current") return "not proven yet";
  if (verdict.status === "overridden") return "fails, which the user accepted";
  return verdict.status === "failed" ? "fails" : "not proven yet";
}

function progress(f: SourceFacts): string[] {
  const t = f.view.thread;
  const head = `Thread ${t.label}, "${clip(oneLine(t.title), MAX_INPUT_LINE)}": ${plural(f.runCount, "run")}.`;
  if (f.runs.length === 0) return [head, "Nothing has run yet."];
  const earlier = f.runCount - f.runs.length;
  return [
    head,
    ...(earlier > 0 ? [`(${plural(earlier, "earlier run")} not listed.)`] : []),
    ...f.runs.map(runLine),
  ];
}

const STATUS: Partial<Record<RunFact["status"], string>> = {
  unresolved: "delivery unknown",
  abandoned: "never sent",
};

function runLine(r: RunFact): string {
  const origin = r.origin === "user" ? "" : ` (${r.origin})`;
  const files = r.stats
    ? r.stats.files === 0
      ? "no file changes"
      : `${plural(r.stats.files, "file")}, +${r.stats.insertions} -${r.stats.deletions}`
    : "no receipt";
  const input = clip(firstLine(r.input), MAX_INPUT_LINE);
  return `- Run ${r.seq}${origin} on ${r.provider} · ${r.model}: ${STATUS[r.status] ?? r.status}, ${files}. Asked: "${input}"`;
}

function changes(f: SourceFacts): string[] {
  if (!f.tree) return ["The previous thread has no Git checkout, so there are no file changes."];
  const c = f.changes;
  if (!c) return ["Nothing has run in this checkout yet, so there's no starting point to compare."];
  if (c.files.length === 0) return ["No files differ from where the task started."];
  const s = c.stats;
  const binary = s.binary > 0 ? `, ${s.binary} binary` : "";
  const lines = c.files.map((x) => {
    const from = x.from ? ` (from ${clip(x.from, MAX_LINE)})` : "";
    const diff = x.binary ? "binary" : `+${x.insertions} -${x.deletions}`;
    return `- ${x.status} ${clip(x.path, MAX_LINE)}${from}: ${diff}`;
  });
  return [
    `Since the task started (tree ${c.baseTree}): ${plural(s.files, "file")}, +${s.insertions} -${s.deletions}${binary}.`,
    ...list(lines, MAX_FILES, "files"),
  ];
}

function checks(all: readonly CheckFact[]): string[] {
  if (all.length === 0) return ["Mythra hasn't run any checks on this thread."];
  const lines = all.map((c) => {
    const exit = c.exitCode === null ? "" : `, exit ${c.exitCode}`;
    const when = c.current ? "on the current files" : "on an older version of the files";
    return `- ${clip(oneLine(c.name), MAX_INPUT_LINE)} (\`${clip(oneLine(c.command), MAX_LINE)}\`): ${c.status} ${when}${exit}`;
  });
  return ["Mythra ran these itself, in the checkout:", ...list(lines, MAX_CHECKS, "checks")];
}

function fromAgent(f: SourceFacts): string[] | null {
  const out: string[] = [];
  if (f.report) {
    const r = f.report.report;
    out.push(`Agent says (its report${runRef(f.report.runSeq)}):`);
    out.push(`Summary: ${clip(norm(r.summary), MAX_SUMMARY)}`);
    for (const [label, items] of [
      ["Verified", r.verified],
      ["Not verified", r.notVerified],
      ["Risks", r.risks],
      ["Follow-ups", r.followUps],
    ] as const) {
      if (items.length === 0) continue;
      out.push(`${label}:`, ...list(items.map(bullet), MAX_LIST, "more"));
    }
  }
  if (f.lastMessage) {
    if (out.length) out.push("");
    out.push(`Agent says (its last message${runRef(f.lastMessage.runSeq)}):`);
    out.push(clip(norm(f.lastMessage.text), MAX_MESSAGE));
  }
  return out.length ? out : null;
}

const RUN_STATE: Record<NonNullable<SourceFacts["runSession"]>["status"], string> = {
  awaitingApproval: "is waiting for approval to start",
  preparing: "is running its setup command",
  running: "is running",
  stopping: "is stopping",
  exited: "has exited",
  failed: "failed to start",
  lost: "was lost when the engine stopped",
};

function state(f: SourceFacts): string[] | null {
  const out: string[] = [];
  const run = f.runSession;
  if (run) {
    const code = run.exitCode === null ? "" : ` with code ${run.exitCode}`;
    out.push(
      `- Run: \`${clip(oneLine(run.command), MAX_LINE)}\` ${RUN_STATE[run.status]}${code} in this checkout.`,
    );
  }
  const queued = f.view.queue;
  if (queued.length > 0) {
    out.push("- Messages queued on the previous thread that were never sent:");
    out.push(...queuedLines(queued));
  }
  return out.length ? out : null;
}

type Queued = Pick<QueueEntry, "input">;

/** Whole messages in their order until one doesn't fit; then how many are missing. */
function queuedLines(queue: readonly Queued[]): string[] {
  const lines: string[] = [];
  let left = MAX_QUEUED;
  for (const [i, q] of queue.entries()) {
    const line = indent(queuedText(q, i), "   ");
    left -= line.length;
    if (left < 0) {
      const n = queue.length - i;
      lines.push(
        `… and ${plural(n, "queued message")} too long to fit here. Ask the user for ${n === 1 ? "it" : "them"}.`,
      );
      break;
    }
    lines.push(line);
  }
  return lines;
}

function queuedText(q: Queued, i: number): string {
  const n = q.input.attachments?.length ?? 0;
  const files = n > 0 ? `\n(It had ${plural(n, "attachment")}, not included here.)` : "";
  return `${i + 1}. ${norm(messageText(q.input))}${files}`;
}

/**
 * What the source says of its queued messages once they're gone from its queue (`checkout: "same"`):
 * which ones the briefing has whole, as it was sent, edits included. The others are given here in
 * full, since nothing else keeps them.
 */
export function queuedNotice(briefing: string, queue: readonly Queued[]): string {
  if (queue.length === 0) return "";
  const sent = `\n${briefing.replace(/\r\n?/g, "\n")}\n`;
  const missing = queue
    .map(queuedText)
    .filter((text) => !sent.includes(`\n${indent(text, "   ")}\n`));
  const files = queue.some((q) => q.input.attachments?.length)
    ? " Attachments weren't carried over."
    : "";
  if (missing.length === 0) {
    const all = queue.length === 1 ? "queued message is" : `${queue.length} queued messages are`;
    return ` Its ${all} in the briefing and no longer queued here.${files}`;
  }
  const carried = queue.length - missing.length;
  const some = `${carried === 0 ? "None" : carried} of its ${plural(queue.length, "queued message")} ${carried === 1 ? "is" : "are"} in the briefing in full, and nothing is queued here any more.`;
  const rest = missing.length === 1 ? "This one isn't" : `These ${missing.length} aren't`;
  return ` ${some}${files} ${rest}, so send what still matters there yourself:\n\n${missing.join("\n\n")}`;
}

function openQuestions(reqs: readonly Request[]): string[] | null {
  if (reqs.length === 0) return null;
  const lines = reqs.map((r) => {
    const p = r.prompt;
    const lead =
      r.state === "undelivered" ? "Answered, but the answer never reached the agent: " : "";
    switch (p.kind) {
      case "approval":
        return `- ${lead}Approval: ${clip(oneLine(p.title), MAX_LINE)}${p.command ? ` (\`${clip(oneLine(p.command), MAX_LINE)}\`)` : ""}`;
      case "question":
        return `- ${lead}Question: ${p.questions.map((q) => clip(oneLine(q.text), MAX_LINE)).join(" / ")}`;
      case "childLaunch":
        return `- ${lead}Launch a sub-agent on ${p.provider} · ${p.model}: ${clip(oneLine(p.taskPreview), MAX_LINE)}`;
      case "runControl":
        return `- ${lead}Run: ${p.action}${p.command ? ` \`${clip(oneLine(p.command), MAX_LINE)}\`` : ""}`;
    }
    return "";
  });
  return [
    "When the last run ended, these were still waiting for an answer:",
    ...list(lines, MAX_LIST, "requests"),
  ];
}

const EXCERPT_KIND: Partial<Record<Item["type"], string>> = {
  user: "From the user",
  assistant: "Agent says",
  reasoning: "Agent's reasoning",
  tool: "Tool",
  report: "Agent says (report)",
  notice: "Notice",
};

function excerpts(f: SourceFacts): string[] | null {
  const runs = new Map(f.runs.map((r) => [r.id as string, r.seq]));
  const parts = f.excerpts.flatMap((item) => {
    const text = excerptText(item);
    const kind = EXCERPT_KIND[item.type];
    if (text === null || !kind) return [];
    const seq = item.turnId ? runs.get(item.turnId) : undefined;
    return [
      `### ${kind}${seq === undefined ? "" : `, run ${seq}`}\n\n${clip(norm(text), MAX_EXCERPT)}`,
    ];
  });
  return parts.length ? ["Picked from the previous thread:", "", parts.join("\n\n")] : null;
}

function excerptText(item: Item): string | null {
  switch (item.type) {
    case "user":
    case "assistant":
    case "reasoning":
    case "notice":
      return item.text;
    case "tool":
      return [item.title, item.command?.cmd, item.summary].filter(Boolean).join("\n");
    case "report":
      return item.report.summary;
    default:
      return null;
  }
}

// ── text helpers ─────────────────────────────────────────────────────────────────────────────

const norm = (s: string) => s.replace(/\r\n?/g, "\n").trim();
const oneLine = (s: string) => norm(s).replace(/\s*\n\s*/g, " ");
const bullet = (s: string) => `- ${clip(oneLine(s), MAX_LINE)}`;
const runRef = (seq: number | null) => (seq === null ? "" : ` from run ${seq}`);

function firstLine(s: string): string {
  const lines = norm(s).split("\n");
  const first = lines.find((l) => l.trim() !== "")?.trim() ?? "";
  return lines.length > 1 && first ? `${first} …` : first;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function indent(text: string, pad: string): string {
  return text
    .split("\n")
    .map((l, i) => (i === 0 ? pad + l : `${pad}   ${l}`))
    .join("\n");
}

/** Never ends inside a surrogate pair. */
function safeEnd(text: string, max: number): number {
  const c = text.charCodeAt(max - 1);
  return c >= 0xd800 && c <= 0xdbff ? max - 1 : max;
}

/** The text, or its first `max` code units plus a marker saying how much was cut. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = safeEnd(text, max);
  return `${text.slice(0, end)}… [cut: ${text.length - end} more characters]`;
}

/** The first `max` lines, plus "… and N more <what>." */
function list(lines: readonly string[], max: number, what: string): string[] {
  if (lines.length <= max) return [...lines];
  return [...lines.slice(0, max), `… and ${lines.length - max} more ${what}.`];
}

// What Plans tell the user: why an item can't be sent or ticked, what to look at before a tick, and
// the timeline notices. Plain sentences the UI shows as they are.
import type { PlanItem } from "@mythra/plans";

const short = (oid: string) => oid.slice(0, 7);

/** `M5.1`, or the start of its text for an item without an ID. */
export function nameOf(item: Pick<PlanItem, "id" | "text">): string {
  if (item.id !== null) return item.id;
  const text = plain(item.text);
  return `“${text.length > 60 ? `${text.slice(0, 60).trimEnd()}…` : text}”`;
}

/** An item's Markdown as plain words, for a title. */
export function plain(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?(?:u|mark)>|\*\*|__|`/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

type Unreadable = "missing" | "outside" | "notFile" | "tooLarge" | "notMarkdown" | "notText";
const UNREADABLE: Record<Unreadable, string> = {
  missing: "isn't in the project folder any more",
  outside: "is outside the project folder",
  notFile: "isn't a file",
  tooLarge: "is too large to read as a plan",
  notMarkdown: "isn't a Markdown file",
  notText: "isn't UTF-8 text",
};

export const planWords = {
  chat: "A chat has no plans. Add a project to use one.",
  noFolder: "This project's folder isn't there right now.",
  unreadable: (path: string, why: Unreadable) => `${path} ${UNREADABLE[why]}.`,

  // Why items can't be sent.
  notGit:
    "Sending items needs a Git project: each one gets a worktree of its own. You can still read the plan here.",
  noCommit:
    "Sending items needs a commit to start from, and this repository has none yet. You can still read the plan here.",
  gone: "It isn't in the plan any more.",
  changed: "The plan says something else now. Look at it again, then send it.",
  ticked: "It's ticked already.",
  active: "An agent has it already.",
  landed: "Its work has landed. Tick it, or leave it open to send it again.",
  partOf: (parent: string) => `It's part of ${parent}, which an agent has already.`,
  partOfLanded: (parent: string) =>
    `It's part of ${parent}, whose work has landed. Tick that one, or leave it open, first.`,
  hasPart: (part: string) => `An agent has ${part}, which is part of it, already.`,
  partOfSent: (parent: string) => `It's part of ${parent}, which is being sent whole.`,
  nothingSent: (refused: readonly string[]) => `Nothing was sent. ${refused.join(" ")}`,

  // Why an item can't be ticked now.
  notFromPlan: "This task wasn't sent from a plan.",
  notLanded: "Nothing for this item has landed yet.",
  leftOpen: "You left this item open.",
  branchGone: (branch: string) => `Your branch ${branch} is gone.`,
  workGone: (branch: string) => `${branch} doesn't have this work any more.`,
  fileNotThere: (path: string, branch: string) =>
    `${path} isn't on ${branch}. Commit the plan there first, then tick the item.`,
  itemGone: (path: string, branch: string) => `${path} on ${branch} doesn't have this item.`,
  dirty: (path: string) =>
    `${path} has uncommitted changes in your project folder. Commit or discard them, then tick the item.`,
  folderBusy: (branch: string) =>
    `Something is running in the folder ${branch} is checked out in. Tick the item when it ends.`,

  // What to look at before a tick.
  renamed: (was: string | undefined, now: string | null) =>
    `It ${was === undefined ? "had no ID" : `was ${was}`} when it was sent and ${now === null ? "has none" : `is ${now}`} now.`,
  reworded: "Its text changed since it was sent.",
  notesChanged: "Its tags, notes or sub-items changed since it was sent.",
  moved: (was: string, now: string) =>
    `It's under “${now || "no heading"}” now, not “${was || "no heading"}”.`,
  openParts: (n: number) =>
    n === 1
      ? "Its open sub-item is ticked with it."
      : `Its ${n} open sub-items are ticked with it.`,
  prNotSeen: (branch: string, pr: string) =>
    `${branch} doesn't seem to have ${pr} yet. If it doesn't, update it first.`,
  localOnly: (branch: string) =>
    `This adds a commit to your ${branch} that GitHub won't have until you push it.`,
  picked: "You picked it: several items could be the one that was sent.",
  several: "Several items could be the one that was sent. Pick it.",
  decide: "Look at the change first, then tick it.",
  stale: "The plan or your branch changed since this was shown. Look again.",
  settled: "This item was settled already.",

  // The commit and the timeline.
  commit: (name: string, path: string) => `Tick ${name} in ${path}`,
  tickedAs: (name: string, path: string, commit: string) =>
    `Ticked ${name} in ${path} (${short(commit)}).`,
  tickedAlready: (name: string, path: string) => `${name} was ticked already in ${path}.`,
  notTicked: (name: string, path: string, why: string) =>
    `${name} isn't ticked in ${path} yet. ${why}`,
  engineStopped: "The engine stopped first.",
  left: (name: string, path: string) => `You left ${name} open in ${path}.`,
};

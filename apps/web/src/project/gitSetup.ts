// What Mythra did to make a folder a Git repository, in words, and the command that does it on request.
import type { CallResult } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { useState } from "react";
import { useCommand } from "../data/commands.ts";

type Added = CallResult<"project.add">["result"];
/** From `project.add`: a repository Mythra made, or the bigger one the folder is in. */
export type GitAdded = Pick<Added, "setup" | "wholeRepository">;
type GitSetup = NonNullable<Added["setup"]>;
type LeftOutFile = GitSetup["leftOut"][number];

const WHY: Record<LeftOutFile["reason"], string> = {
  secret: "looks like a secret",
  large: "over 50 MB",
  repository: "a repository of its own",
  unknown: "left out",
};
const NAMED = 3;

export const leftOutWhy = (f: LeftOutFile) => WHY[f.reason];

/** ".env (looks like a secret), demo.mp4 (over 50 MB) and 4 more", or "" for none. */
export function leftOutText(files: readonly LeftOutFile[], count: number): string {
  const named = files.slice(0, NAMED).map((f) => `${f.path} (${leftOutWhy(f)})`);
  const more = count - named.length;
  if (more > 0) return `${named.join(", ")} and ${more} more`;
  return named.length > 1
    ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`
    : (named[0] ?? "");
}

export const SET_UP_GIT = {
  folder: {
    action: "Set up Git",
    why: "This folder has no Git, so agents work right in it. With Git, each thread gets its own copy and you choose what lands. Mythra would commit your files as they are, without secrets and very large files.",
  },
  unborn: {
    action: "Make the first commit",
    why: "This repository has no commits, so agents work right in the folder. After a first commit each thread gets its own copy. Mythra would commit your files as they are, without secrets and very large files.",
  },
} as const;

/** The whole outcome in a line or two, for a note. */
export function setupText(s: GitSetup): string {
  if (s.problem) return s.problem;
  const files = s.files === 1 ? "1 file" : `${s.files} files`;
  const left = leftOutText(s.leftOut, s.leftOutCount);
  const done = s.initialized ? "Git is set up" : "The first commit is made";
  return `${done}, with ${files}.${left ? ` Left out: ${left}. Threads' own copies won't have those.` : ""}`;
}

/** `project.setUpGit`, and how it went. */
export function useSetUpGit(projectId: ProjectId) {
  const command = useCommand("project.setUpGit");
  const [outcome, setOutcome] = useState<GitSetup>();
  return {
    ...command,
    outcome,
    run: async () => setOutcome((await command.run({ projectId }))?.result.setup),
  };
}

import type { CallResult } from "@mythra/client";

/** What `cleanup.remove` answered. */
export type Removal = CallResult<"cleanup.remove">["result"];

/** What `cleanup.preview` answered. */
export type Preview = CallResult<"cleanup.preview">;
type Item = Preview["threads"][number];

/** Why a thread stays for now. */
export const WHY: Record<string, string> = {
  waiting: "Needs you",
  running: "Working",
  checks: "Checks running",
  run: "Run or terminal open",
  setup: "Setting up",
  quarantined: "Waiting after a restart",
  busy: "Busy with Git",
};

/** What goes with a thread that nobody kept. */
export const lossText = (t: Item) =>
  t.loses?.kind === "files"
    ? `${t.loses.count === 1 ? "1 file" : `${t.loses.count} files`} in its folder`
    : `${t.loses?.count === 1 ? "1 changed file" : `${t.loses?.count ?? 0} changed files`}`;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "a, b and c". */
export function listText(said: readonly string[]): string {
  return said.length > 1 ? `${said.slice(0, -1).join(", ")} and ${said.at(-1)}` : (said[0] ?? "");
}

/** "2 projects, 5 threads and 1 chat"; parts with none are left out. */
export function countText(parts: [n: number, one: string, many?: string][]): string {
  return listText(parts.filter(([n]) => n > 0).map((p) => plural(...p)));
}

/** "2 projects and 9 threads": what a removal took out. */
export function removedText(r: Removal): string {
  return (
    countText([
      [r.removed.projects, "project"],
      [r.removed.threads, "thread"],
    ]) || "nothing"
  );
}

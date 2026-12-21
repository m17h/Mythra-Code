import type { CallResult } from "@mythra/client";

/** What `cleanup.remove` answered. */
export type Removal = CallResult<"cleanup.remove">["result"];

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** "a, b and c". */
export function listText(said: readonly string[]): string {
  return said.length > 1 ? `${said.slice(0, -1).join(", ")} and ${said.at(-1)}` : (said[0] ?? "");
}

/** "2 projects, 5 threads and 1 chat"; parts with none are left out. */
export function countText(parts: [number, string][]): string {
  return listText(parts.filter(([n]) => n > 0).map(([n, what]) => plural(n, what)));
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

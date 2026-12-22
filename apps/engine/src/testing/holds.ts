// Stops an engine process at one exact step, so a kill-and-reopen test (M1.9) can end it right there:
// after Git moved the files and before the branch, say. The test arms a hold in the engine's home;
// the next step that matches writes the hold's id next to it and never returns. Only the work that
// took the step waits: the engine, and every other thread, goes on.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Gh, type Git, samePath } from "@mythra/git";

export interface Hold {
  id: string;
  /** `git <arguments>`, `gh <arguments>`, `open <provider>` or `answer <provider>`, or its start. */
  step: string;
  /** The folder it's for (not for an answer). Any, when left out. */
  cwd?: string;
  /** `before` the step does anything, or `after` it did and before the engine hears of it. */
  when: "before" | "after";
}

const armedFile = (home: string) => join(home, "holds.jsonl");
const heldFile = (home: string) => join(home, "held.log");

const lines = (file: string): string[] => {
  try {
    return readFileSync(file, "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

/** The test's side: the engine stops at `hold` the next time it gets there. */
export function armHold(home: string, hold: Hold): void {
  appendFileSync(armedFile(home), `${JSON.stringify(hold)}\n`);
}

/** The holds the engine has reached. */
export const heldAt = (home: string): string[] => lines(heldFile(home));

/** Before a reopen: the new engine runs through. */
export function clearHolds(home: string): void {
  writeFileSync(armedFile(home), "");
}

export interface Holds {
  step<T>(name: string, cwd: string | undefined, run: () => Promise<T>): Promise<T>;
  git(inner: Git): Git;
  gh(inner: Gh): Gh;
}

/** The engine's side (fake-engine.ts): its Git, gh, and provider opens and answers go through `step`. */
export function createHolds(home: string): Holds {
  const armed = (when: Hold["when"], name: string, cwd: string | undefined) =>
    lines(armedFile(home))
      .map((l) => JSON.parse(l) as Hold)
      .find(
        (h) =>
          h.when === when &&
          name.startsWith(h.step) &&
          (h.cwd === undefined || (cwd !== undefined && samePath(h.cwd, cwd))),
      );
  const stop = (h: Hold): Promise<never> => {
    appendFileSync(heldFile(home), `${h.id}\n`);
    return new Promise(() => {});
  };
  const step: Holds["step"] = async (name, cwd, run) => {
    const before = armed("before", name, cwd);
    if (before) return stop(before);
    const result = await run();
    const after = armed("after", name, cwd);
    return after ? stop(after) : result;
  };
  return {
    step,
    git(inner) {
      const run: Git["run"] = (args, o) =>
        step(`git ${args.join(" ")}`, o.cwd, () => inner.run(args, o));
      return {
        run,
        text: async (args, o) => (await run(args, o)).stdout.toString("utf8").replace(/\n$/, ""),
      };
    },
    gh: (inner) => ({
      run: (args, o) => step(`gh ${args.join(" ")}`, o.cwd, () => inner.run(args, o)),
    }),
  };
}

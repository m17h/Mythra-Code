// quirk: GIT-056
// Undo calls off only a merge, rebase, cherry-pick or revert that a turn it undoes began. The user's own would be lost for good.
import { expect, it } from "vitest";
import { operationToCallOff } from "./plan.ts";

/** `start:end` for each turn, then what's under way now: its name, "-" for none, "?" unknown. */
const called = (text: string) => {
  const operation = (m = "") => (m === "?" ? null : m === "-" ? "" : m);
  const words = text.split(" ");
  const points = words.slice(0, -1).flatMap((turn) => {
    const [start, end] = turn.split(":");
    return [
      { tree: "", operation: operation(start), end: false },
      ...(end ? [{ tree: "", operation: operation(end), end: true }] : []),
    ];
  });
  return operationToCallOff([
    ...points,
    { tree: "", operation: operation(words.at(-1)), end: false },
  ]);
};

it.each([
  ["begun in the turn", "-:m m", "m"],
  ["begun in a later turn, which is undone too", "-:- -:m m", "m"],
  ["begun in a turn whose end wasn't noted", "- m", "m"],
  ["the user's, from before the turn", "m:m m", null],
  ["the user's, called off and another begun by the turn", "u:m m", null],
  ["begun by hand after the turn", "-:- m", null],
  ["begun by hand between two turns", "-:- m:m m", null],
  ["the turn's called off and another begun by hand", "-:m u", null],
  ["finished by a later turn, which began another", "-:m m:r r", "r"],
  ["finished since", "-:m -", null],
  ["from turns nobody looked at", "?:? m", null],
  ["known only from the second turn on", "-:? m:m m", null],
])("%s", (_, points, merge) => {
  expect(called(points)).toBe(merge);
});

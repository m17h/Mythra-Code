// The screen a hidden terminal is read from: a program that redraws itself must read as what a person
// would see, also when a sequence arrives in two pieces.
import { expect, it } from "vitest";
import { Screen } from "./screen.ts";

const E = "\x1b";
const shown = (chunks: string[], cols = 20, rows = 4) => {
  const s = new Screen(cols, rows);
  for (const c of chunks) s.write(c);
  return s.lines();
};

it.each<[string, string[], string[]]>([
  ["a line drawn over", [`Loading...\r${E}[KDone`], ["Done", "", "", ""]],
  ["blanks skipped, not printed", [`${E}[2;2Hab${E}[3X${E}[3Ccd`], ["", " ab   cd", "", ""]],
  ["a sequence in two pieces", [`${E}[2`, `;3Hx${E}]0;tit`, `le\x07y`], ["", "  xy", "", ""]],
  ["the end of a full screen", ["1\r\n2\r\n3\r\n4\r\n5"], ["2", "3", "4", "5"]],
  ["a line longer than the screen", ["x".repeat(22)], ["x".repeat(20), "xx", "", ""]],
  ["all wiped", [`a\r\nb${E}[2J${E}[Hc`], ["c", "", "", ""]],
  ["what stands below wiped", [`a\r\nb\r\nc${E}[2;1H${E}[J`], ["a", "", "", ""]],
  ["colours and links", [`${E}[38;2;1;2;3mA${E}[m${E}]8;;https://x${E}\\B`], ["AB", "", "", ""]],
])("shows %s", (_, chunks, lines) => {
  expect(shown(chunks)).toEqual(lines);
});

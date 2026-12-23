// `pnpm dev:ui --long`: a conversation long enough to scroll, whose next answers stream at a
// provider's pace, for looking at (and timing) what the transcript does while text comes in.
import type { FakeStep, FakeTurn } from "@mythra/provider-kit";
import { reply, rng } from "./perf/content.ts";

/** About 100 tokens a second, a fast model's pace. */
const CHUNK = 12;
const EVERY_MS = 30;

const r = rng(7);
const work = (n: number): FakeStep[] => [
  { op: "toolStart", id: `c${n}`, kind: "command", title: "Run the tests", cmd: "pnpm test" },
  { op: "toolOutput", id: `c${n}`, output: "7 passed\n" },
  { op: "toolEnd", id: `c${n}`, status: "done", exitCode: 0 },
];
const end: FakeStep = { op: "end", status: "completed" };

const answer = (n: number): FakeStep[] => [
  ...work(n),
  { op: "text", text: `${reply(r, n)}\n\n${reply(r, n + 3)}` },
];

/** The answers already there. The first is long enough that the thread has older messages to load. */
export const LONG_BEFORE: readonly FakeTurn[] = Array.from({ length: 12 }, (_, turn) => ({
  steps: [...Array.from({ length: turn ? 1 : 52 }, (_, n) => answer(turn + n)).flat(), end],
}));

/** The answers to what's sent from the window: a moment of work, then a long reply, streamed. */
export const LONG_NEXT: readonly FakeTurn[] = Array.from({ length: 12 }, (_, n) => ({
  steps: [
    { op: "sleep", ms: 1_500 },
    ...work(100 + n),
    { op: "sleep", ms: 500 },
    {
      op: "text",
      text: Array.from({ length: 12 }, (_, i) => reply(r, i)).join("\n\n"),
      chunk: CHUNK,
      everyMs: EVERY_MS,
    },
    end,
  ],
}));

/** As long, and waiting on you: its card is there when it opens. */
export const LONG_ASKS: readonly FakeTurn[] = [
  {
    steps: [
      ...Array.from({ length: 52 }, (_, n) => answer(n)).flat(),
      {
        op: "approval",
        id: "a1",
        title: "Run the migration",
        action: "command",
        command: "pnpm db:migrate",
      },
      end,
    ],
  },
];

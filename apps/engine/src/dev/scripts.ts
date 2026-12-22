// What each seeded thread's fake provider plays (FakeScript turns), plus the default turn any new
// thread gets. Output carries ANSI colour, links and file paths, so the timeline's output view has
// something real to render.
import { crc32, deflateSync } from "node:zlib";
import type { FakeStep, FakeTurn } from "@mythra/provider-kit";

const HOUR = 60 * 60_000;
const ESC = "\u001b";
const green = (s: string) => `${ESC}[32m${s}${ESC}[39m`;
const red = (s: string) => `${ESC}[31m${s}${ESC}[39m`;
const dim = (s: string) => `${ESC}[2m${s}${ESC}[22m`;

type Step = FakeStep;
const text = (t: string, chunk = 24): Step => ({ op: "text", text: t, chunk });
const think = (t: string): Step => ({ op: "text", text: t, channel: "reasoning", chunk: 40 });
const cmd = (id: string, title: string, line: string): Step => ({
  op: "toolStart",
  id,
  kind: "command",
  title,
  cmd: line,
});
const out = (id: string, output: string): Step => ({ op: "toolOutput", id, output });
const done = (id: string, exitCode = 0): Step => ({
  op: "toolEnd",
  id,
  status: exitCode === 0 ? "done" : "failed",
  exitCode,
});
const tool = (id: string, kind: "read" | "edit" | "search", title: string, paths: string[]) => [
  { op: "toolStart", id, kind, title, paths } as Step,
  { op: "toolEnd", id, status: "done" } as Step,
];
const usage = (input: number, output: number, cost: number | null): Step => ({
  op: "usage",
  input,
  output,
  cached: Math.round(input * 0.6),
  cost,
});
const end = (status: "completed" | "failed" | "interrupted" = "completed"): Step => ({
  op: "end",
  status,
});

const TEST_OUTPUT = [
  `${dim("> acme-web@0.4.0 test")}`,
  `${dim("> vitest run")}`,
  "",
  ` ${green("✓")} src/theme.test.ts ${dim("(4 tests) 12ms")}`,
  ` ${green("✓")} src/toggle.test.tsx ${dim("(3 tests) 41ms")}`,
  "",
  ` Test Files  ${green("2 passed")} (2)`,
  `      Tests  ${green("7 passed")} (7)`,
  `   Duration  812ms`,
  "",
].join("\n");

/** The finished work log: reasoning, reads, edits, commands with output, a picture, then the answer. */
export function darkModeTurns(png: string): FakeTurn[] {
  return [
    {
      steps: [
        think(
          "The theme lives in src/theme.ts. I'll add a `mode` signal, persist it, and wire a toggle into the header.",
        ),
        ...tool("r1", "search", "Search for prefers-color-scheme", ["src"]),
        ...tool("r2", "read", "Read src/theme.ts", ["src/theme.ts"]),
        ...tool("e1", "edit", "Edit src/theme.ts", ["src/theme.ts"]),
        ...tool("e2", "edit", "Edit src/components/Header.tsx", ["src/components/Header.tsx"]),
        cmd("c1", "Run the tests", "pnpm test"),
        out("c1", TEST_OUTPUT.slice(0, 120)),
        out("c1", TEST_OUTPUT.slice(120)),
        done("c1"),
        cmd("c2", "Type-check", "pnpm exec tsc --noEmit"),
        out(
          "c2",
          `src/components/Header.tsx(14,7): ${red("error")} TS2322: Type 'string' is not assignable to type 'Mode'.\n`,
        ),
        done("c2", 2),
        ...tool("e3", "edit", "Edit src/components/Header.tsx", ["src/components/Header.tsx"]),
        cmd("c3", "Type-check", "pnpm exec tsc --noEmit"),
        done("c3"),
        cmd("c4", "Start the dev server", "pnpm dev --port 5180"),
        // The seeder shows a chart through `/mcp` (mythra_show) while this waits, then allows it.
        {
          op: "approval",
          id: "a1",
          title: "Run pnpm dev --port 5180",
          action: "command",
          command: "pnpm dev --port 5180",
        },
        out("c4", `\n  ${green("VITE")} ready in 214 ms\n\n  ➜  Local:   http://localhost:5180/\n`),
        done("c4"),
        {
          op: "image",
          id: "shot1",
          source: "screenshot",
          base64: png,
          mime: "image/png",
          alt: "The header with the new toggle",
        },
        text(
          "Dark mode is in.\n\n- `src/theme.ts:3` keeps the mode and saves it to `localStorage`.\n- The [header](src/components/Header.tsx) has a toggle (see the screenshot), typed with `@types/react`.\n- Tests and the type check pass.\n\nOne thing to decide: should **System** be the default for new visitors?",
        ),
        usage(18_400, 2_150, 0.071),
        end(),
      ],
    },
    {
      steps: [
        ...tool("e4", "edit", "Edit src/theme.ts", ["src/theme.ts"]),
        cmd("c5", "Run the tests", "pnpm test"),
        out("c5", TEST_OUTPUT),
        done("c5"),
        text("Done: **System** is now the default, and an explicit choice still wins."),
        usage(6_200, 420, 0.019),
        end(),
      ],
    },
  ];
}

export const INVOICE_TURN: FakeTurn = {
  steps: [
    ...tool("r1", "read", "Read src/invoice.ts", ["src/invoice.ts"]),
    text(
      [
        "An **invoice** belongs to one customer and holds line items. Totals are computed, never stored:",
        "",
        "```ts",
        "export function total(invoice: Invoice): Cents {",
        "  return invoice.lines.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0);",
        "}",
        "```",
        "",
        "```mermaid",
        "flowchart LR",
        "  Customer --> Invoice",
        "  Invoice --> LineItem",
        "  Invoice --> Payment",
        "```",
        "",
        "| State | Meaning |",
        "|---|---|",
        "| draft | still editable |",
        "| open | sent, awaiting payment |",
        "| paid | settled |",
      ].join("\n"),
    ),
    usage(9_800, 640, null),
    end(),
  ],
};

/** Any message to the finished invoice thread: it works for a moment, asks to run something, then asks. */
export const INVOICE_ASK_TURN: FakeTurn = {
  steps: [
    text("I'll add an `overdue` state, then run the billing tests."),
    { op: "sleep", ms: 2_000 },
    cmd("c1", "Run the billing tests", "pnpm test src/invoice.test.ts"),
    {
      op: "approval",
      id: "a1",
      title: "Run pnpm test src/invoice.test.ts",
      action: "command",
      command: "pnpm test src/invoice.test.ts",
    },
    out("c1", TEST_OUTPUT),
    done("c1"),
    { op: "sleep", ms: 2_000 },
    {
      op: "question",
      id: "q1",
      text: "When does an open invoice become overdue?",
      options: ["On its due date", "The day after", "After a week of grace"],
    },
    text("Good. An open invoice becomes `overdue` then, and paying it settles it as before."),
    end(),
  ],
};

export const RATE_LIMIT_TURN: FakeTurn = {
  steps: [
    text("I'll add a token bucket in front of the public routes."),
    ...tool("e1", "edit", "Edit src/middleware/rate-limit.ts", ["src/middleware/rate-limit.ts"]),
    cmd("c1", "Run the load test", "pnpm bench:api"),
    out("c1", "warming up…\nrps=1180 p50=8ms p99=41ms\nrps=1204 p50=8ms p99=44ms\n"),
    { op: "toolEnd", id: "c1", status: "cancelled" },
    usage(7_100, 380, 0.022),
    end("interrupted"),
  ],
};

export const FLAKY_TURN: FakeTurn = {
  steps: [
    cmd("c1", "Run the login test 20 times", "pnpm vitest run login --repeat 20"),
    out(
      "c1",
      ` ${red("✗")} login > remembers the session ${dim("(run 7)")}\n   AssertionError: expected null to equal 'tok_123'\n    at src/login.test.ts:42:18\n`,
    ),
    done("c1", 1),
    usage(5_400, 210, null),
    {
      op: "end",
      status: "failed",
      error: { kind: "crash", message: "The provider process exited unexpectedly (code 3)." },
    },
  ],
};

export const UPGRADE_TURN: FakeTurn = {
  steps: [
    text("Three packages have major updates. I need to run the upgrade."),
    cmd("c1", "Upgrade dependencies", "pnpm up --latest"),
    {
      op: "approval",
      id: "a1",
      title: "Run pnpm up --latest",
      action: "command",
      command: "pnpm up --latest",
    },
    end(),
  ],
};

export const CHART_QUESTION_TURN: FakeTurn = {
  steps: [
    text("Before I add charts, one choice:"),
    {
      op: "question",
      id: "q1",
      text: "Which chart library should the dashboard use?",
      options: ["Chart.js", "Recharts", "ECharts"],
    },
    end(),
  ],
};

/** Running for hours: dev-server output keeps arriving for a minute, then it stays busy. */
export const ROUTER_TURN: FakeTurn = {
  steps: [
    think("The router mixes data loading with rendering; split loaders out first."),
    ...tool("r1", "read", "Read src/router.ts", ["src/router.ts"]),
    // One the provider runs itself (CLAUDE-082): no child thread, and marked as such.
    { op: "toolStart", id: "n1", kind: "subagent", title: "/list-routes" },
    text("Splitting the loaders out of `src/router.ts`. I'll keep the dev server running."),
    cmd("c1", "Start the dev server", "pnpm dev"),
    out("c1", `\n  ${green("VITE")} ready in 198 ms\n\n  ➜  Local:   http://localhost:5174/\n`),
    ...Array.from({ length: 20 }, (_, i): Step[] => [
      { op: "sleep", ms: 3_000 },
      out(
        "c1",
        `${dim(`12:00:${String(i * 3).padStart(2, "0")}`)} [hmr] update src/routes/${i}.tsx\n`,
      ),
    ]).flat(),
    { op: "sleep", ms: 6 * HOUR },
    end(),
  ],
};

export const PARENT_TURNS: FakeTurn[] = [
  {
    steps: [
      text("I'll split the release prep across three sub-agents.", 200),
      // The seeder delegates through `/mcp` (mythra_delegate) while this waits, then allows it.
      { op: "approval", id: "a1", title: "Start three sub-agents", action: "other" },
      { op: "text", text: "They're running; I'll report back as each one finishes.", id: "t2" },
      usage(4_200, 300, 0.012),
      end(),
    ],
  },
  { steps: [text("The audit is back: 4 issues block 2.1. Waiting on the others."), end()] },
  { steps: [text("The bundle check failed; I'll look at it once the notes are drafted."), end()] },
];

export const CHILD_TURNS: Record<"done" | "running" | "failed", FakeTurn> = {
  done: {
    steps: [
      ...tool("s1", "search", "Search open issues labelled 2.1", ["."]),
      text("Found 4 blockers: #212, #218, #230, #233."),
      usage(3_000, 200, null),
      end(),
    ],
  },
  running: {
    steps: [
      text("Drafting the notes from the merged changes…"),
      cmd("c1", "List merged changes", "git log --oneline v2.0.0..HEAD"),
      out("c1", "a1b2c3d Add dark mode\n9f8e7d6 Rate limit the API\n5a4b3c2 Fix login flake\n"),
      done("c1"),
      { op: "sleep", ms: 6 * HOUR },
      end(),
    ],
  },
  failed: {
    steps: [
      cmd("c1", "Measure the bundle", "pnpm build && pnpm size"),
      out("c1", `dist/index.js  ${red("212.4 kB")} (limit 200 kB)\n`),
      done("c1", 1),
      { op: "end", status: "failed", error: { kind: "unknown", message: "Size limit exceeded." } },
    ],
  },
};

/** Work a plan limit stops halfway (M3.38): the thread then offers the provider's other account. */
export function limitTurn(retryAt: string): FakeTurn {
  return {
    steps: [
      ...tool("r1", "read", "Read src/invoice.ts", ["src/invoice.ts"]),
      text("The guide needs a section per breaking change. Starting with how totals are computed."),
      ...tool("e1", "edit", "Edit docs/migrating-to-2.md", ["docs/migrating-to-2.md"]),
      usage(31_200, 1_840, null),
      {
        op: "end",
        status: "failed",
        error: { kind: "usageLimit", message: "You've reached your 5-hour limit.", retryAt },
      },
    ],
  };
}

/** A chat's plain answer: no project, no files. */
export const CHAT_FLAGS_TURN: FakeTurn = {
  steps: [
    text(
      [
        "Name a flag for **what it changes**, not for the ticket: `checkout.new-summary` says more",
        "than `JIRA-1234` a year from now.",
        "",
        "- Start with the area: `billing.`, `search.`, `checkout.`",
        "- Describe the new behaviour, so `on` means the new thing.",
        "- Give each flag an owner and a date to remove it.",
      ].join("\n"),
    ),
    usage(2_100, 180, null),
    end(),
  ],
};

/** A chat that shows a diagram: the seeder calls mythra_show while the approval waits. */
export const CHAT_FLOW_TURNS: FakeTurn[] = [
  {
    steps: [
      text("Here's the usual authorization-code flow with PKCE.", 200),
      { op: "approval", id: "a1", title: "Show the sign-in diagram", action: "other" },
      text("The verifier never leaves the app, so a stolen code is useless on its own."),
      usage(3_400, 260, 0.009),
      end(),
    ],
  },
];

/** A chat waiting on the user's answer. */
export const CHAT_QUESTION_TURN: FakeTurn = {
  steps: [
    text("Happy to plan it. First:"),
    {
      op: "question",
      id: "q1",
      text: "How many days should the offsite be?",
      options: ["One day", "Two days", "Three days"],
    },
    end(),
  ],
};

/** Any thread created in the UI: a short answer with a command, so a send shows something. */
export const DEFAULT_TURN: FakeTurn = {
  steps: [
    think("A scripted fake turn from the UI dev harness."),
    cmd("c1", "Show the folder", "git status --short"),
    out("c1", " M src/app.ts\n?? notes.md\n"),
    done("c1"),
    text(
      "This is the **fake provider** answering. Edit `apps/engine/src/dev/scripts.ts` to change it.",
    ),
    usage(1_200, 90, null),
    end(),
  ],
};

/** A 480×270 PNG: a gradient with a header bar and a toggle, as a stand-in screenshot. */
export function samplePng(): string {
  const w = 480;
  const h = 270;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      const header = y < 40;
      const toggle = header && x > 410 && x < 460 && y > 12 && y < 28;
      const t = x / w;
      const rgb = toggle
        ? [250, 200, 80]
        : header
          ? [30, 32, 40]
          : [Math.round(40 + 60 * t), Math.round(44 + 40 * (y / h)), Math.round(70 + 90 * t)];
      raw.set(rgb, row + 1 + x * 3);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return png.toString("base64");
}

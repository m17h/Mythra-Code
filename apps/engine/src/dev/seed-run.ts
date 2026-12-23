// The Run button's scenes: a shop with a page to serve, tests that fail and nothing saved yet, and
// an agent that asks to set the button up.
import type { FakeTurn } from "@mythra/provider-kit";

const SERVER = `import { createServer } from "node:http";

const page = "<!doctype html><title>Corner Shop</title><h1>Corner Shop</h1><p>Fresh bread, daily.</p>";
createServer((req, res) => {
  console.log(req.method, req.url);
  res.setHeader("content-type", "text/html").end(page);
}).listen(0, "127.0.0.1", function () {
  console.log("Corner Shop is ready");
  console.log(\`Local: http://localhost:\${this.address().port}/\`);
});
`;

const TEST = `import assert from "node:assert";
import { total } from "./cart.js";

assert.equal(total([{ price: 2, count: 3 }]), 6);
`;

export const SHOP_FILES: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "corner-shop", version: "0.1.0", private: true, type: "module", scripts: { dev: "node server.js", test: "node cart.test.js" } }, null, 2)}\n`,
  "README.md": "# corner-shop\n\nA small shop.\n",
  "server.js": SERVER,
  "cart.js": "export const sum = (lines) => lines.reduce((n, l) => n + l.price * l.count, 0);\n",
  "cart.test.js": TEST,
};

/** Still at work while its agent's call to `mythra_run_commands` waits for the user. */
export const RUN_SETUP_TURN: FakeTurn = {
  steps: [
    {
      op: "text",
      text: "The app starts with `npm run dev`, and the tests run with `npm test`. I'll put both behind the Run button.",
    },
    { op: "sleep", ms: 3_600_000 },
  ],
};

const RUN_COMMANDS = {
  save: [
    { name: "Shop", command: "npm run dev" },
    { name: "Tests", command: "npm test" },
  ],
};

/** Asks to save them, and calls again while the user hasn't answered, as the tool tells an agent to. */
export async function askToSave(call: (args: unknown) => Promise<string>): Promise<void> {
  let args: unknown = RUN_COMMANDS;
  for (;;) {
    const r = JSON.parse(await call(args)) as { status?: string; requestId?: string };
    if (r.status !== "waiting") return;
    args = { requestId: r.requestId };
  }
}

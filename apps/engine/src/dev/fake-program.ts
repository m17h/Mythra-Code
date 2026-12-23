// A stand-in for an installed program and its update, for the UI dev harness and the updates' tests:
// never the user's Claude Code or Codex. The program is a file that holds its version; the update is a
// short Node script that prints what a real one does and writes the new version there.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { explainInstaller, type InstalledProgram, type UpdateSupport } from "@mythra/provider-kit";

export interface FakeProgram {
  /** The provider it belongs to. */
  program: string;
  name: string;
  installed: string;
  newest: string;
  sideBySide: boolean;
  /** `hang` never ends by itself; `fail` leaves the old version, as npm does with one in use. */
  outcome: "ok" | "fail" | "hang";
  /** What `fail` prints; npm's words about a program in use by default. */
  error?: string;
  /** How long it stays open after saying it's done, as `claude update` can. */
  lingerMs?: number;
  /** What the new version's first start takes; one with less time than that isn't found. */
  firstStartMs?: number;
  /** How long the newest version takes to arrive. */
  checkMs?: number;
  /** Between the lines it prints. */
  stepMs?: number;
  method?: string;
  command?: string;
}

const SCRIPT = `
const [file, from, to, outcome, step, error, linger] = process.argv.slice(2);
const wait = () => new Promise((r) => setTimeout(r, Number(step)));
console.log("Current version: " + from);
await wait();
console.log("\\u001b[2mDownloading " + to + "\\u001b[0m");
process.stdout.write("10%\\r60%\\r100%\\n");
if (outcome === "hang") setInterval(() => {}, 1000);
else {
  await wait();
  if (outcome === "fail") {
    console.error(error);
    process.exit(1);
  }
  (await import("node:fs")).writeFileSync(file, to);
  console.log("Successfully updated from " + from + " to version " + to);
  setTimeout(() => {}, Number(linger));
}
`;

const IN_USE = `npm error code EBUSY
npm error syscall rename
npm error EBUSY: resource busy or locked, rename 'codex.exe'`;

export function fakeProgram(dir: string, o: FakeProgram): UpdateSupport & { asks: () => number } {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${o.program}.version`);
  const script = join(dir, "update.mjs");
  if (!existsSync(file)) writeFileSync(file, o.installed);
  writeFileSync(script, SCRIPT);
  let asks = 0;
  const env = Object.fromEntries(
    Object.entries(process.env).flatMap(([k, v]) => (v === undefined ? [] : [[k, v]])),
  );
  return {
    program: o.program,
    asks: () => asks,
    async inspect(ctx): Promise<InstalledProgram | null> {
      const version = readFileSync(file, "utf8").trim();
      if (!version) return null;
      const fresh = version !== o.installed;
      if (fresh && (o.firstStartMs ?? 0) > (ctx.startMs ?? 10_000)) return null;
      const step = String(o.stepMs ?? 0);
      const args = [
        script,
        file,
        version,
        o.newest,
        o.outcome,
        step,
        o.error ?? IN_USE,
        String(o.lingerMs ?? 0),
      ];
      return {
        path: join(dir, `${o.program}.exe`),
        version,
        method: o.method ?? "Its own installer",
        run: { command: { kind: "argv", file: process.execPath, args }, env, cwd: dir },
        command: o.command ?? `${o.program} update`,
        note: null,
        sideBySide: o.sideBySide,
        async latest() {
          asks++;
          if (o.checkMs) await new Promise((r) => setTimeout(r, o.checkMs));
          return o.newest;
        },
      };
    },
    explain: (log) => explainInstaller(log, o.name),
    finished: (log) => /^Successfully updated/m.test(log),
  };
}

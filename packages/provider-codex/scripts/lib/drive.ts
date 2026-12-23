// Driving a real Codex for a recording: a turn, one the user gives answers in, and Codex without
// Mythra's pins.
import {
  type ProcessLauncher,
  type ProviderSession,
  TurnReader,
  turnStreamProblems,
} from "@mythra/provider-kit";
import { delegationPins } from "../../src/config.ts";

export async function turn(s: ProviderSession, text: string): Promise<void> {
  await finish(new TurnReader(s.send({ text })));
}

/** A turn in which the user gives these answers, in turn, to what Mythra asks. */
export async function answering(s: ProviderSession, optionIds: readonly string[]): Promise<void> {
  const r = new TurnReader(s.send({ text: "Use your tools." }));
  const seen = new Set<string>();
  for (const optionId of optionIds) {
    const asked = await r.waitFor("request.opened", 60_000, (e) => !seen.has(e.requestId));
    seen.add(asked.requestId);
    await s.respond(asked.requestId, { kind: "approval", optionId });
  }
  await finish(r);
}

export async function finish(r: TurnReader): Promise<void> {
  const events = await r.finish(60_000);
  console.log(`  ${events.map((e) => e.type).join(", ")}: ${JSON.stringify(r.terminal())}`);
  for (const problem of turnStreamProblems(events)) console.log(`  PROBLEM: ${problem}`);
}

/** Codex as it runs without Mythra's pins: they're taken out of what's sent to it. */
export function withoutPins(launcher: ProcessLauncher): ProcessLauncher {
  // Each pin stands before something else (the question tool's feature), so its comma goes too.
  const { agents, features } = delegationPins();
  const pins = [`"agents":${JSON.stringify(agents)},`, `${JSON.stringify(features).slice(1, -1)},`];
  const unpinned = (text: string) => pins.reduce((t, pin) => t.replace(pin, ""), text);
  return {
    ...launcher,
    spawn(spec) {
      const proc = launcher.spawn(spec);
      return { ...proc, write: (text, o) => proc.write(unpinned(text), o) };
    },
  };
}

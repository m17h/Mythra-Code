// Which feature port serves a method this item doesn't implement itself.
import type { MethodName } from "@mythra/protocol";
import type { FeaturePorts } from "./ports.ts";

const BY_PREFIX: readonly [string, keyof FeaturePorts][] = [
  ["child.", "delegation"],
  ["checks.", "checks"],
  ["checkRun.", "checks"],
  ["runConfig.", "checks"],
  ["receipt.", "receipts"],
  ["attempt.", "receipts"],
  ["criteria.", "receipts"],
  ["runSession.", "runSessions"],
  ["output.", "runSessions"],
  ["terminal.", "terminal"],
  ["voice.", "voice"],
  ["usage.", "usage"],
  ["limits.set", "usage"],
  ["handoff.", "handoff"],
  ["land.", "handoff"],
  ["relay.", "relay"],
  ["host.", "host"],
  ["blob.", "host"],
  ["checkout.", "host"],
  ["project.relink", "host"],
  ["engine.", "engineControl"],
  ["providers.refresh", "engineControl"],
];

export function featureFor(method: MethodName): keyof FeaturePorts | null {
  return BY_PREFIX.find(([p]) => method.startsWith(p))?.[1] ?? null;
}

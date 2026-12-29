// Which feature port serves a method (or a topic) this item doesn't implement itself.
import type { MethodName, TopicName } from "@mythra/protocol";
import type { FeaturePorts } from "./ports.ts";

const BY_PREFIX: readonly [string, keyof FeaturePorts][] = [
  ["child.", "delegation"],
  ["followUp.", "delegation"],
  ["checks.", "checks"],
  ["checkRun.", "checks"],
  ["runConfig.", "checks"],
  ["receipt.", "receipts"],
  // How long attempts ran and what they used is read from the usage records.
  ["attempt.totals", "usage"],
  ["attempt.", "receipts"],
  ["review.", "reviews"],
  ["runSession.", "runSessions"],
  ["output.", "runSessions"],
  ["terminal.", "terminal"],
  // Signing in; the rest of `accounts.*` and `thread.continueOnAccount` are core's.
  ["accounts.signIn", "accounts"],
  ["accounts.cancelSignIn", "accounts"],
  ["voice.", "voice"],
  ["usage.history", "usageHistory"],
  ["usage.", "usage"],
  ["limits.set", "usage"],
  ["handoff.", "handoff"],
  ["relay.", "relay"],
  ["instructions.", "agentConfig"],
  ["projectConfig.", "agentConfig"],
  ["presets.", "agentConfig"],
  ["host.", "host"],
  ["blob.", "host"],
  ["checkout.", "host"],
  ["project.relink", "host"],
  ["engine.", "engineControl"],
  ["providers.refresh", "engineControl"],
  // Provider keys sit in the OS keychain beside the dictation key, which is OpenRouter's
  // (decisions/0010); Claude's and Codex's have entries of their own (decisions/0011).
  ["providers.setKey", "voice"],
  ["providers.clearKey", "voice"],
  ["titles.", "titles"],
  ["disk.", "disk"],
  ["github.", "github"],
  ["updates.", "programUpdates"],
];

export function featureFor(method: MethodName): keyof FeaturePorts | null {
  return BY_PREFIX.find(([p]) => method.startsWith(p))?.[1] ?? null;
}

const TOPIC_OWNERS: Partial<Record<TopicName, keyof FeaturePorts>> = {
  engine: "engineControl",
  output: "runSessions",
  usage: "usage",
  relay: "relay",
  disk: "disk",
  github: "github",
  updates: "programUpdates",
};

/** The feature port that serves a topic's snapshot, for the topics core doesn't read itself. */
export function featureForTopic(topic: TopicName): keyof FeaturePorts | null {
  return TOPIC_OWNERS[topic] ?? null;
}

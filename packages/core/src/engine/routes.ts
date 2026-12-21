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
  ["instructions.", "agentConfig"],
  ["projectConfig.", "agentConfig"],
  ["presets.", "agentConfig"],
  ["host.", "host"],
  ["blob.", "host"],
  ["checkout.", "host"],
  ["project.relink", "host"],
  ["engine.", "engineControl"],
  ["providers.refresh", "engineControl"],
  // A provider key is the dictation key (one keychain entry, decisions/0010): voice keeps it.
  ["providers.setKey", "voice"],
  ["providers.clearKey", "voice"],
  ["titles.", "titles"],
  ["oldData.", "oldData"],
];

export function featureFor(method: MethodName): keyof FeaturePorts | null {
  return BY_PREFIX.find(([p]) => method.startsWith(p))?.[1] ?? null;
}

const TOPIC_OWNERS: Partial<Record<TopicName, keyof FeaturePorts>> = {
  engine: "engineControl",
  output: "runSessions",
  usage: "usage",
  relay: "relay",
  oldData: "oldData",
};

/** The feature port that serves a topic's snapshot, for the topics core doesn't read itself. */
export function featureForTopic(topic: TopicName): keyof FeaturePorts | null {
  return TOPIC_OWNERS[topic] ?? null;
}

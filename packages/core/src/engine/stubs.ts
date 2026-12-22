// Features other plan items build. Until they land, every method is absent, so the command bus
// answers CAPABILITY_UNSUPPORTED (and turn-end hooks do nothing).
import type { FeaturePorts } from "./ports.ts";

export function unsupportedFeatures(): FeaturePorts {
  return {
    checks: {},
    receipts: {},
    reviews: {},
    runSessions: {},
    terminal: {},
    accounts: {},
    voice: {},
    usage: {},
    usageHistory: {},
    handoff: {},
    relay: {},
    github: {},
    programUpdates: {},
    agentConfig: {},
    host: {},
    engineControl: {},
    delegation: {},
    titles: {},
    disk: {},
  };
}

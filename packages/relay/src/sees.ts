// Data for the per-thread "What this agent sees" panel. Always built from the current settings:
// nothing is cached between calls.
import { dirname } from "node:path";
import { detectRelay } from "./detect.ts";
import { defaultRelayEnv, type Provider, type RelayEnv } from "./env.ts";
import { type InstructionLayer, resolveInstructions } from "./instructions.ts";
import type { ScanProblem } from "./scan.ts";
import {
  type ResolvedSkill,
  resolveSkills,
  type SkillIndexEntry,
  skillsIndexFor,
} from "./skills.ts";

export type SkillLoad =
  | "native" // the provider finds it in a folder it scans
  | "injected" // the engine lists it in the session's skills index
  | "by-name"; // manual-only and not in a scanned folder: the user names it, Relay's block says where

export interface SeenSkill {
  name: string;
  description: string | null;
  path: string;
  /** The skills folder it was found in (its source root). */
  root: string;
  source: ResolvedSkill["sourceRoot"];
  invocation: ResolvedSkill["invocation"][Provider];
  load: SkillLoad;
  relayId: string | null;
  /** Paths of other skills this provider sees under the same name. */
  conflicts: string[];
}

export interface WhatThisAgentSees {
  provider: Provider;
  checkout: string | null;
  isolated: boolean;
  instructions: InstructionLayer[];
  skills: SeenSkill[];
  /** What the engine adds to the session: never anything the provider already loads. */
  injection: { skillsIndex: SkillIndexEntry[]; instructionBytes: number };
  relay: {
    configured: boolean;
    helperPresent: boolean;
    libraryPath: string | null;
    libraryValid: boolean;
    libraryOptions: Awaited<ReturnType<typeof detectRelay>>["library"]["options"];
    deployedSkills: number;
    lastKnownSync: string | null;
  };
  problems: ScanProblem[];
}

export async function buildWhatThisAgentSees(
  provider: Provider,
  checkout: string | null,
  opts: { env?: RelayEnv | undefined; isolated?: boolean | undefined } = {},
): Promise<WhatThisAgentSees> {
  const env = opts.env ?? defaultRelayEnv();
  const isolated = { [provider]: !!opts.isolated };
  const [detection, skills, instructions] = await Promise.all([
    detectRelay({ env }),
    resolveSkills({ env, checkout, isolated }),
    resolveInstructions({ env, checkout, providers: [provider], isolated }),
  ]);
  const seen: SeenSkill[] = [];
  for (const s of skills.skills) {
    if (!s.intended[provider] && !s.native[provider]) continue;
    const load: SkillLoad = s.native[provider]
      ? "native"
      : s.needsInjection[provider]
        ? "injected"
        : "by-name";
    seen.push({
      name: s.name,
      description: s.description,
      path: s.path,
      root: s.locations.find((l) => l.root === s.sourceRoot)?.rootPath ?? dirname(s.path),
      source: s.sourceRoot,
      invocation: s.invocation[provider],
      load,
      relayId: s.relay?.id ?? null,
      conflicts: [],
    });
  }
  // A name clash only matters among the skills this provider actually sees.
  for (const s of seen) {
    s.conflicts = seen
      .filter((o) => o !== s && o.name.toLowerCase() === s.name.toLowerCase())
      .map((o) => o.path);
  }
  return {
    provider,
    checkout,
    isolated: !!opts.isolated,
    instructions: instructions.layers,
    skills: seen,
    injection: {
      skillsIndex: skillsIndexFor(provider, skills),
      instructionBytes: instructions.injectedBytes[provider],
    },
    relay: {
      configured: detection.configured.ok,
      helperPresent: detection.helper.present,
      libraryPath: detection.library.path,
      libraryValid: detection.library.valid,
      libraryOptions: detection.library.options,
      deployedSkills: detection.deployedSkills.filter(
        (d) => d.status === "linked" || d.status === "copied",
      ).length,
      lastKnownSync: detection.lastKnownSync.at,
    },
    problems: skills.problems,
  };
}

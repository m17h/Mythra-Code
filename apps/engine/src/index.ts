import { packageName as core } from "@mythra/core";
import { packageName as git } from "@mythra/git";
import { packageName as importV1 } from "@mythra/import-v1";
import { packageName as plans } from "@mythra/plans";
import { packageName as protocol } from "@mythra/protocol";
import { packageName as providerClaude } from "@mythra/provider-claude";
import { packageName as providerCodex } from "@mythra/provider-codex";
import { packageName as providerKit } from "@mythra/provider-kit";
import { packageName as relay } from "@mythra/relay";

/** Placeholder until M1: lists the packages the engine wires together. */
export function wiredPackages(): readonly string[] {
  return [protocol, core, providerKit, providerClaude, providerCodex, git, relay, plans, importV1];
}

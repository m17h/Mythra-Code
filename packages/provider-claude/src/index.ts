import { packageName as protocol } from "@mythra/protocol";
import { packageName as providerKit } from "@mythra/provider-kit";

/** Placeholder until this package's first plan item lands. */
export const packageName = "@mythra/provider-claude";

export const dependsOn: readonly string[] = [providerKit, protocol];

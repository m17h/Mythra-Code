import { packageName as protocol } from "@mythra/protocol";

/** Placeholder until this package's first plan item lands. */
export const packageName = "@mythra/core";

export const dependsOn: readonly string[] = [protocol];

/** The pure lifecycle reducers (lifecycle.md, M1.2). */
export * as lifecycle from "./lifecycle/index.ts";

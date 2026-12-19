import { packageName as protocol } from "@mythra/protocol";

export const packageName = "@mythra/core";

export const dependsOn: readonly string[] = [protocol];

/** The pure lifecycle reducers (lifecycle.md, M1.2). */
export * as lifecycle from "./lifecycle/index.ts";
export * from "./store/index.ts";

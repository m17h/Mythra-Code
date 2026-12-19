import { packageName as protocol } from "@mythra/protocol";

export const packageName = "@mythra/core";

export const dependsOn: readonly string[] = [protocol];

export * from "./store/index.ts";
/** The pure lifecycle reducers (lifecycle.md, M1.2). */
export * as lifecycle from "./lifecycle/index.ts";

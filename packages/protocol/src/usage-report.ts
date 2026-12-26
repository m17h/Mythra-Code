// The anonymous usage report (docs/decisions/0023): everything Mythra sends about how it's used, and all the
// server in services/usage accepts. One report per install and UTC day. Adding a field here means
// changing that decision first; usage-report.test.ts holds the list.
import { z } from "zod";
import { ProviderId } from "./primitives.ts";

/** How many days a report that didn't get through is tried again; after that it's dropped. */
export const USAGE_DAYS_KEPT = 7;
/** What a model that isn't known to be public (a custom endpoint's) is counted as. */
export const OTHER_MODEL = "other";

export const UsageReport = z.strictObject({
  /** Random, made once on the user's computer. */
  installId: z.uuidv4(),
  /** The day it's about, in UTC. */
  day: z.iso.date(),
  version: z
    .string()
    .max(40)
    .regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9a-z.-]{1,20})?$/i),
  channel: z.enum(["stable", "beta"]),
  os: z.enum(["windows", "macos"]),
  /** The major version: 11 for Windows 11. */
  osVersion: z.int().min(1).max(99),
  arch: z.enum(["x64", "arm64"]),
  /** How many turns ran on each provider and model that day. Empty when the app was only open. */
  turns: z
    .array(
      z.strictObject({
        provider: ProviderId,
        /** The model's public ID, or `OTHER_MODEL`. */
        model: z.string().regex(/^[a-z0-9][a-z0-9._:/~-]{0,99}$/),
        count: z.int().min(1).max(100_000),
      }),
    )
    .max(100),
});
export type UsageReport = z.infer<typeof UsageReport>;

// Publish and promote never act by default: a run is either a dry run or names the version it's for.
import { parseArgs } from "node:util";
import { UsageError } from "../lib/steps.mjs";

/** The parsed options, plus `confirmed`. */
export function intent(command, version, { options = {}, args = process.argv.slice(2) } = {}) {
  const usage = `usage: pnpm ${command} --dry-run | --confirm ${version}`;
  let values;
  try {
    const all = { ...options, "dry-run": { type: "boolean" }, confirm: { type: "string" } };
    ({ values } = parseArgs({ args, options: all }));
  } catch (e) {
    throw new UsageError(`${e.message}\n${usage}`);
  }
  const confirmed = values.confirm !== undefined;
  if (confirmed === Boolean(values["dry-run"])) {
    throw new UsageError(`choose a dry run or --confirm\n${usage}`);
  }
  if (confirmed && values.confirm !== version) {
    throw new UsageError(`this checkout is ${version}, not ${values.confirm}\n${usage}`);
  }
  return { ...values, confirmed };
}

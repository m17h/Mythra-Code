// Git config for one command, through the environment, so `args[0]` stays the command's name and
// nothing is written to a config file.
import type { Env } from "./run.ts";

export function configEnv(entries: readonly (readonly [string, string])[]): Env {
  const env: Env = { GIT_CONFIG_COUNT: String(entries.length) };
  for (const [i, [key, value]] of entries.entries()) {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  }
  return env;
}

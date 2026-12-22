// Runs before each test file that needs no page (vitest.config.ts). Those files share a few processes: starting one per
// file took a fifth of the suite's CPU time. So each file gets here what a process of its own would
// give it: fresh copies of our modules and, whatever the file before it did, the environment,
// folder, clock and globals the process started with. No test can depend on what another file left.
import { afterAll, vi } from "vitest";

vi.resetModules();

const env = { ...process.env };
const folder = process.cwd();

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
  Object.assign(process.env, env);
  process.chdir(folder);
});

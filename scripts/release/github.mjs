// GitHub, through the `gh` CLI. `reader` can only send GET requests, so what gets just a reader can't
// change anything there. Publish and promote each have one write step, after `--confirm <version>`.
import { exec } from "../lib/steps.mjs";

/** @typedef {(args: string[], step: object) => ReturnType<typeof exec>} Gh */

/** @type {Gh} */
export const gh = (args, step) => exec("gh", args, step);

/**
 * @param {string} repo "owner/name"
 * @param {{ log: import("node:stream").Writable, signal: AbortSignal }} step
 * @param {Gh} run
 */
export function reader(repo, step, run = gh) {
  /** The answer's text, or `null` when there's no such thing. */
  async function get(path, accept = "application/vnd.github+json") {
    const args = ["api", "--method", "GET", "-H", `Accept: ${accept}`, `repos/${repo}/${path}`];
    const { code, stdout, stderr } = await run(args, step);
    if (code === 0) return stdout;
    if (/HTTP (404|422)/.test(stderr)) return null;
    throw new Error(`GitHub didn't answer (${stderr.trim() || `gh exit code ${code}`})`);
  }
  const json = async (path) => JSON.parse(await get(path));
  return {
    /** The release for a tag, drafts included (only a list shows those), or `undefined`. */
    release: async (tag) => (await json("releases?per_page=50")).find((r) => r.tag_name === tag),
    /** The tag every install is offered. */
    latestTag: async () => (await json("releases/latest"))?.tag_name,
    hasCommit: async (sha) => (await get(`commits/${sha}`)) !== null,
    /** An uploaded file's text. */
    asset: (id) => get(`releases/assets/${id}`, "application/octet-stream"),
  };
}

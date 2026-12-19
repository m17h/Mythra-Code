// Fixture scrubbing beyond provider-kit's recorder (which removes secrets, emails and the home
// folder): account and organization ids, the user's own commands, skills and plugins, and the
// temp folder the recording ran in. Fixtures are committed, so nothing personal may remain.
import { basename } from "node:path";

type Rec = Record<string, unknown>;

const DROP_KEYS =
  /(?:organization_uuid|org_uuid|account_uuid|stored_login|user_id|^pid$|output_styles_dir)/i;
const EMPTY_LISTS = new Set([
  "commands",
  "slash_commands",
  "skills",
  "plugins",
  "agents",
  "mcp_servers",
]);

function clean(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(clean);
  if (!v || typeof v !== "object") return v;
  const out: Rec = {};
  for (const [k, inner] of Object.entries(v as Rec)) {
    if (DROP_KEYS.test(k)) continue;
    if (EMPTY_LISTS.has(k) && Array.isArray(inner)) out[k] = [];
    else if (k === "organization" && typeof inner === "string") out[k] = "Example";
    else if (k === "email" && typeof inner === "string") out[k] = "user@example.com";
    else out[k] = clean(inner);
  }
  return out;
}

/**
 * Cleans every line of a recorded JSONL fixture. The temp work folder's name becomes `<work>`, and
 * the home folder's project-slug form (`C--Users-<name>`, in memory paths) becomes `home`.
 */
export function sanitizeFixture(text: string, homeDir: string): string {
  const slug = homeDir.replace(/[^A-Za-z0-9]/g, "-");
  // Streamed tool input splits paths across chunks, past the recorder's home scrub.
  const user = basename(homeDir);
  const userRe = new RegExp(user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .map((line) =>
      JSON.stringify(clean(JSON.parse(line)))
        .replace(/mythra-claude-rec-\w+/g, "<work>")
        .split(slug)
        .join("home")
        .replace(user.length >= 3 ? userRe : /$^/, "user"),
    )
    .join("\n")
    .concat("\n");
}

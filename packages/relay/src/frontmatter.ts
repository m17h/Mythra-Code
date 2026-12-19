// SKILL.md frontmatter and the agents' own invocation switches (Agent Relay docs §5.2a):
// Claude Code reads `disable-model-invocation: true`; Codex reads `agents/openai.yaml` with
// `policy.allow_implicit_invocation: false`. Only the few keys Mythra shows are parsed.
import { join } from "node:path";
import { readCapped } from "./fsutil.ts";

export interface SkillMeta {
  name: string | null;
  description: string | null;
  /** Claude Code hides the skill from the model; the user runs `/name`. */
  claudeManual: boolean;
  /** Codex never invokes it implicitly; the user runs `$name`. */
  codexManual: boolean;
}

const MAX_SKILL_MD = 256 * 1024;

function unquote(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && (t[0] === '"' || t[0] === "'") && t.at(-1) === t[0]) {
    const inner = t.slice(1, -1);
    return t[0] === "'" ? inner.replaceAll("''", "'") : inner.replace(/\\"/g, '"');
  }
  return t;
}

/** Top-level `key: value` pairs of a YAML frontmatter block, with `>` / `|` block scalars. */
export function parseFrontmatter(text: string): Record<string, string> {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return {};
  const out: Record<string, string> = {};
  let i = 1;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim() === "---" || line.trim() === "...") break;
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    i++;
    if (!m?.[1]) continue;
    const key = m[1];
    const raw = (m[2] ?? "").replace(/\s+#.*$/, "");
    if (/^[>|][+-]?$/.test(raw.trim())) {
      const parts: string[] = [];
      while (i < lines.length && /^(\s+|$)/.test(lines[i] ?? "")) {
        if ((lines[i] ?? "").trim() === "---") break;
        parts.push((lines[i] ?? "").trim());
        i++;
      }
      out[key] = raw.startsWith(">") ? parts.join(" ").trim() : parts.join("\n").trim();
    } else {
      out[key] = unquote(raw);
    }
  }
  return out;
}

export async function readSkillMeta(skillDir: string): Promise<SkillMeta> {
  const md = await readCapped(join(skillDir, "SKILL.md"), MAX_SKILL_MD);
  const fm = md ? parseFrontmatter(md.text) : {};
  const yaml = await readCapped(join(skillDir, "agents", "openai.yaml"), 64 * 1024);
  return {
    name: fm.name?.trim() || null,
    description: fm.description?.trim() || null,
    claudeManual: fm["disable-model-invocation"]?.toLowerCase() === "true",
    codexManual: yaml ? codexPolicyManual(yaml.text) : false,
  };
}

/** `policy:` → `allow_implicit_invocation: false` in agents/openai.yaml. */
export function codexPolicyManual(yaml: string): boolean {
  let inPolicy = false;
  for (const line of yaml.split(/\r?\n/)) {
    if (/^\S/.test(line)) inPolicy = /^policy:\s*$/.test(line);
    else if (inPolicy && /^\s+allow_implicit_invocation:\s*false\b/.test(line)) return true;
  }
  return false;
}

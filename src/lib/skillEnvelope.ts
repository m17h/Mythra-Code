/**
 * Reader for the provider-facing skill envelope built by native skill
 * resolution (src-tauri/src/skills.rs `build_skill_envelope`).
 *
 * Current form, plain text after one preamble line:
 *   <mythra_code_invoked_skills>
 *   preamble
 *   <skill name="…" source="…" aliases="…">
 *   raw Markdown
 *   </skill>
 *   <document name="…" source="…">…</document>
 *   <user_message>            (or <system_prompt>)
 *   original authored text
 *   </user_message>
 *   </mythra_code_invoked_skills>
 *
 * Inside element text only a `<` that starts one of the reserved tags is
 * escaped (`&lt;`, with one more `amp;` added to an already-escaped form), so
 * decoding restores the exact authored text. Older provider histories carry a
 * JSON payload instead; it is returned unchanged in `legacy`.
 */
export const SKILL_ENVELOPE_TAG = "mythra_code_invoked_skills";

const OPEN = `<${SKILL_ENVELOPE_TAG}>\n`;
const CLOSE = `\n</${SKILL_ENVELOPE_TAG}>`;
const MAX_LEGACY_PAYLOAD_CHARACTERS = 2_000_000;
const ENTRY_OPEN = /<(skill|document)((?: [a-z]+="[^"\n]*")*)>\n/y;
const RESERVED_TEXT_ESCAPE = /&((?:amp;)*)lt;(\/?(?:mythra_code_invoked_skills|skill|document|user_message|system_prompt)(?![A-Za-z0-9_-]))/g;
const ATTRIBUTE_ESCAPES: Record<string, string> = { amp: "&", quot: "\"", lt: "<", gt: ">", "#10": "\n", "#13": "\r" };

export interface SkillEnvelopeEntry {
  kind: "skill" | "document";
  name: string;
  sourcePath: string;
  aliases?: string[];
  instructions: string;
}

export interface SkillEnvelope {
  preamble: string;
  /** Well-formed skill/document entries, in delivered order. */
  skills: SkillEnvelopeEntry[];
  userMessage?: string;
  systemPrompt?: string;
  /** Provider text after the closing tag, such as generated attached context. */
  suffix: string;
  /** The envelope with its original message omitted (current form only). */
  withoutOriginal?: string;
  /** Raw JSON payload of an envelope written before the plain-text form. */
  legacy?: Record<string, unknown>;
}

function decodeText(text: string): string {
  return text.replace(RESERVED_TEXT_ESCAPE, (_match, amps: string, tag: string) => amps ? `&${amps.slice(4)}lt;${tag}` : `<${tag}`);
}

function decodeAttribute(value: string): string {
  return value.replace(/&(amp|quot|lt|gt|#10|#13);/g, (_match, name: string) => ATTRIBUTE_ESCAPES[name]);
}

function legacyEntries(skills: unknown[]): SkillEnvelopeEntry[] {
  return skills.flatMap((skill) => {
    if (!skill || typeof skill !== "object") return [];
    const entry = skill as Record<string, unknown>;
    if ((entry.kind !== "skill" && entry.kind !== "document") || typeof entry.name !== "string"
      || typeof entry.sourcePath !== "string" || typeof entry.instructions !== "string") return [];
    return [{ kind: entry.kind, name: entry.name, sourcePath: entry.sourcePath, instructions: entry.instructions,
      ...(Array.isArray(entry.aliases) ? { aliases: entry.aliases.filter((alias): alias is string => typeof alias === "string") } : {}) }];
  });
}

/** `undefined`: the text is not an envelope. `null`: it starts like one but is malformed. */
export function parseSkillEnvelope(text: string): SkillEnvelope | null | undefined {
  if (!text.startsWith(OPEN)) return undefined;
  const preambleEnd = text.indexOf("\n", OPEN.length);
  const end = text.indexOf(CLOSE, OPEN.length - 1);
  if (preambleEnd < 0 || end < preambleEnd) return null;
  const preamble = text.slice(OPEN.length, preambleEnd);
  const suffix = text.slice(end + CLOSE.length);
  const bodyStart = preambleEnd + 1;
  if (text[bodyStart] === "{") {
    if (end - preambleEnd > MAX_LEGACY_PAYLOAD_CHARACTERS) return null;
    let payload: unknown;
    try { payload = JSON.parse(text.slice(bodyStart, end)); } catch { return null; }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    const legacy = payload as Record<string, unknown>;
    if (!Array.isArray(legacy.skills) || (typeof legacy.userMessage !== "string" && typeof legacy.systemPrompt !== "string")) return null;
    return { preamble, skills: legacyEntries(legacy.skills), suffix, legacy,
      ...(typeof legacy.userMessage === "string" ? { userMessage: legacy.userMessage } : {}),
      ...(typeof legacy.systemPrompt === "string" ? { systemPrompt: legacy.systemPrompt } : {}) };
  }
  const body = text.slice(0, end);
  const skills: SkillEnvelopeEntry[] = [];
  let position = bodyStart;
  for (;;) {
    ENTRY_OPEN.lastIndex = position;
    const opening = ENTRY_OPEN.exec(body);
    if (!opening) break;
    const kind = opening[1] as SkillEnvelopeEntry["kind"];
    const attributes = Object.fromEntries([...opening[2].matchAll(/ ([a-z]+)="([^"]*)"/g)].map(([, key, value]) => [key, decodeAttribute(value)]));
    const contentStart = position + opening[0].length;
    const closing = `\n</${kind}>\n`;
    const closeAt = body.indexOf(closing, contentStart);
    if (closeAt < 0 || typeof attributes.name !== "string" || typeof attributes.source !== "string") return null;
    skills.push({ kind, name: attributes.name, sourcePath: attributes.source, instructions: decodeText(body.slice(contentStart, closeAt)),
      ...(attributes.aliases ? { aliases: attributes.aliases.split(" ").filter(Boolean) } : {}) });
    position = closeAt + closing.length;
  }
  for (const [tag, field] of [["user_message", "userMessage"], ["system_prompt", "systemPrompt"]] as const) {
    const open = `<${tag}>\n`;
    const close = `\n</${tag}>`;
    if (!body.startsWith(open, position) || !body.endsWith(close) || body.length - position < open.length + close.length) continue;
    const original = decodeText(body.slice(position + open.length, body.length - close.length));
    return { preamble, skills, suffix, withoutOriginal: `${text.slice(0, position)}</${SKILL_ENVELOPE_TAG}>`,
      ...(field === "userMessage" ? { userMessage: original } : { systemPrompt: original }) };
  }
  return null;
}

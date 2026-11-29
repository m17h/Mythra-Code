import type { ProjectOverrides, ProjectPromptProfile } from "../types";

/**
 * Legacy, migration only. Project prompt profiles and the app-stored project
 * prompt are retired: turns read the project's CLAUDE.md / AGENTS.md instead.
 * Saved values are only validated on load (never stripped when valid), so
 * the legacy import card can still offer them.
 */
const MAX_PROJECT_PROMPT_PROFILES = 30;
const MAX_PROJECT_PROMPT_PROFILE_NAME = 80;
const MAX_PROJECT_PROFILE_PROMPT = 120000;

/** Invalid snapshots are discarded whole, never repaired into different instructions. */
export function sanitizeProjectPromptProfiles(value: unknown): ProjectPromptProfile[] {
  if (!Array.isArray(value)) return [];
  const profiles: ProjectPromptProfile[] = [];
  const ids = new Set<string>();
  for (const entry of value.slice(0, MAX_PROJECT_PROMPT_PROFILES)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const raw = entry as Record<string, unknown>;
    if (typeof raw.id !== "string" || !raw.id.trim() || raw.id.length > 100 || ids.has(raw.id)
      || typeof raw.name !== "string" || !raw.name.trim() || raw.name.length > MAX_PROJECT_PROMPT_PROFILE_NAME
      || typeof raw.prompt !== "string" || !raw.prompt.trim() || raw.prompt.length > MAX_PROJECT_PROFILE_PROMPT
      || (raw.mode !== "append" && raw.mode !== "replace")) continue;
    profiles.push({ id: raw.id, name: raw.name.trim(), prompt: raw.prompt, mode: raw.mode });
    ids.add(raw.id);
  }
  return profiles;
}

/** Selection is metadata only. A corrupt/stale id never replaces the active text. */
export function sanitizeProjectPromptProfileOverrides(overrides: ProjectOverrides): ProjectOverrides {
  const result = { ...overrides };
  const profiles = sanitizeProjectPromptProfiles(overrides.systemPromptProfiles);
  if (profiles.length) result.systemPromptProfiles = profiles;
  else delete result.systemPromptProfiles;
  const selected = profiles.find((profile) => profile.id === overrides.systemPromptProfileId);
  if (!selected || selected.prompt.trim() !== overrides.systemPrompt?.trim() || selected.mode !== (overrides.systemPromptMode ?? "replace")) {
    delete result.systemPromptProfileId;
  }
  return result;
}

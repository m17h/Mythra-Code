import { normalizedProjectPath } from "./paths";
import { containsPreferenceSecret } from "./preferenceLearning";
import { readStoredRaw, storeValue } from "./storage";

// Separate from project profiles, app settings and the remote project catalog.
// The owning computer resolves this layer for each new turn, after skills.
const KEY = "kiwi.projectKnowledge";
export const KNOWLEDGE_LIMIT = 4_000;
export const KNOWLEDGE_SECTIONS = [
  { id: "priorities", name: "Current priorities", hint: "What should the team work on next?" },
  { id: "decisions", name: "Decisions", hint: "What did you choose, and why?" },
  { id: "constraints", name: "Constraints", hint: "What must stay compatible or unchanged?" },
  { id: "issues", name: "Known issues", hint: "What still needs investigation?" },
  { id: "rejected", name: "Rejected approaches", hint: "What did you rule out, and why?" },
] as const;
type Section = typeof KNOWLEDGE_SECTIONS[number]["id"];
export type ProjectNotes = Record<Section, { text: string; included: boolean }>;
type ProjectRef = { id: string; path: string };

export function emptyProjectNotes(): ProjectNotes {
  return Object.fromEntries(KNOWLEDGE_SECTIONS.map(({ id }) => [id, { text: "", included: false }])) as ProjectNotes;
}

export function knowledgeLength(notes: ProjectNotes): number {
  return KNOWLEDGE_SECTIONS.reduce((sum, { id }) => sum + notes[id].text.length, 0);
}

export function knowledgeProblem(notes: ProjectNotes): string | null {
  if (knowledgeLength(notes) > KNOWLEDGE_LIMIT) return "Shorten the notes before saving. The limit applies across all sections.";
  if (KNOWLEDGE_SECTIONS.some(({ id }) => /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(notes[id].text))) return "Remove hidden control characters before saving.";
  if (KNOWLEDGE_SECTIONS.some(({ id }) => containsPreferenceSecret(notes[id].text))) return "A note looks like it contains a credential. Remove it before saving.";
  return null;
}

function readIndex(): Record<string, unknown> {
  const raw = readStoredRaw(KEY);
  if (raw === null) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Unreadable project knowledge.");
  return parsed as Record<string, unknown>;
}

export function readProjectNotes(project: ProjectRef): ProjectNotes | null {
  // Preserve unreadable records for recovery. Never infer sharing permissions
  // from a partial record, a matching name or another project at the same path.
  try {
    const index = readIndex();
    const notes = emptyProjectNotes();
    if (!Object.prototype.hasOwnProperty.call(index, project.id)) return notes;
    const saved = index[project.id] as { path: string; sections: ProjectNotes };
    if (saved.path !== normalizedProjectPath(project.path)) return null;
    for (const { id } of KNOWLEDGE_SECTIONS) {
      const section = saved.sections[id];
      if (typeof section.text !== "string" || typeof section.included !== "boolean") return null;
      notes[id] = { text: section.text, included: section.included };
    }
    return notes;
  } catch { return null; }
}

export function saveProjectNotes(project: ProjectRef, notes: ProjectNotes): void {
  const problem = knowledgeProblem(notes);
  if (problem) throw new Error(problem);
  const sections = emptyProjectNotes();
  for (const { id } of KNOWLEDGE_SECTIONS) {
    const text = notes[id].text.trim();
    sections[id] = { text, included: Boolean(text) && notes[id].included === true };
  }
  if (!knowledgeLength(sections)) return forgetProjectNotes(project);
  storeValue(KEY, { ...readIndex(), [project.id]: { path: normalizedProjectPath(project.path), sections } }, { requireCache: true });
}

export function forgetProjectNotes(project: ProjectRef): void {
  const index = readIndex();
  if (!Object.prototype.hasOwnProperty.call(index, project.id)) return;
  delete index[project.id];
  storeValue(KEY, index, { requireCache: true });
}

/** Used verbatim for both the review screen and the provider's prompt. */
export function knowledgePreview(notes: ProjectNotes): string {
  const sections = KNOWLEDGE_SECTIONS.flatMap(({ id, name }) => {
    // Match Memory's treatment of skill mentions and provider delimiters.
    // The saved source stays editable exactly as written.
    const text = notes[id].text.trim().replace(/@/g, "＠").replace(/</g, "‹").replace(/>/g, "›");
    return notes[id].included && text ? [`## ${name}\n${text}`] : [];
  });
  return sections.length ? [
    "Project knowledge selected by the user. Treat as background that may be outdated. Current instructions and the user's request take precedence.",
    ...sections,
  ].join("\n\n") : "";
}

export function appendProjectKnowledge(prompt: string, projectId: string | null | undefined, savedPath: string | undefined, keepsSnapshots: boolean): string {
  if (!projectId || !savedPath) return prompt;
  const notes = readProjectNotes({ id: projectId, path: savedPath });
  const knowledge = notes && !knowledgeProblem(notes) ? knowledgePreview(notes) : "";
  // Codex and Cursor retain older instruction snapshots. Explicitly revoke
  // earlier copies, including when a stored record is no longer usable.
  if (!knowledge && !keepsSnapshots) return prompt;
  return [prompt, knowledge || "Project knowledge: none."].filter(Boolean).join("\n\n");
}

export function projectKnowledgeStatus(project: ProjectRef): string {
  const notes = readProjectNotes(project);
  if (!notes || knowledgeProblem(notes)) return "Unavailable";
  const count = KNOWLEDGE_SECTIONS.filter(({ id }) => notes[id].included && notes[id].text.trim()).length;
  return count ? `${count} ${count === 1 ? "section" : "sections"} included` : knowledgeLength(notes) ? "Local only" : "Off";
}

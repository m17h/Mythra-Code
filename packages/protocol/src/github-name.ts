// The name of the GitHub repository made with a new project (decisions/0017, F1): what the UI
// suggests from the project's name, and the rule the UI and the engine both check.

const MAX = 100;

/**
 * A repository name GitHub takes, from a project's name: accents come off their letters, spaces
 * become `-`, and what GitHub refuses is dropped. Empty when nothing is left ("日本").
 */
export function suggestRepoName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[^\w.\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/^-+/, "")
    .slice(0, MAX)
    .replace(/(\.(git|wiki))+$/i, "")
    .replace(/^\.+$/, "");
}

/** Why GitHub (or `gh`, which reads a leading `-` as an option) won't take `name`, or null. */
export function repoNameProblem(name: string): string | null {
  if (name === "") return "Give the repository a name.";
  if (!/^[\w.-]+$/.test(name)) return "Use only letters A–Z, numbers, and . _ -";
  if (name.length > MAX) return `Use at most ${MAX} characters.`;
  if (name.startsWith("-")) return "The name can't start with a dash.";
  if (/^\.+$/.test(name)) return "Choose another name.";
  if (/\.(git|wiki)$/i.test(name)) return "The name can't end in .git or .wiki.";
  return null;
}

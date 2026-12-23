// The names of GitHub repositories, as the UI and the engine both read them: the one made for a project
// (decisions/0017, F1), what's suggested from its name and the rule it has to follow; and the one to
// clone, however the user wrote it.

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

export interface CloneSource {
  /** What Git clones; never with a user's password or token in it. */
  url: string;
  /** The repository's own name, for its folder. */
  name: string;
}

/**
 * The repository a user means by `owner/name`, its page on GitHub or a clone URL; null for anything Git
 * shouldn't be given. `site`: GitHub, or the stand-in for it on this computer.
 */
export function cloneSource(text: string, site = "https://github.com"): CloneSource | null {
  const typed = text.trim();
  const short = /^([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(typed);
  if (short) return onSite(site, short[1], short[2]);
  // `github.com/owner/name`, as browsers show it.
  const full = /^(?:www\.)?github\.com\//i.test(typed) ? `https://${typed}` : typed;
  const scp = /^[\w.-]+@[\w.-]+:(?!\/\/)([\w./~-]+)$/.exec(full);
  if (scp) return named(full, scp[1] ?? "");
  let url: URL;
  try {
    url = new URL(full);
  } catch {
    return null;
  }
  if (url.origin === site || /^https?:\/\/(www\.)?github\.com$/i.test(url.origin)) {
    // Any page of it: its issues, a branch, a file.
    const [, owner, name] = url.pathname.split("/");
    return onSite(url.origin === site ? site : "https://github.com", owner, name);
  }
  if (url.protocol === "https:") url.username = "";
  else if (url.protocol !== "ssh:" || url.hostname.startsWith("-")) return null;
  url.password = "";
  return named(url.href, url.pathname);
}

function onSite(site: string, owner = "", name = ""): CloneSource | null {
  const repo = name.replace(/\.git$/i, "");
  if (!/^[\w-]+$/.test(owner) || repoNameProblem(repo)) return null;
  return { url: `${site}/${owner}/${repo}.git`, name: repo };
}

function named(url: string, path: string): CloneSource | null {
  const name =
    path
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "")
      .split("/")
      .pop() ?? "";
  return /^[\w.-]+$/.test(name) && !/^\.+$/.test(name) ? { url, name } : null;
}

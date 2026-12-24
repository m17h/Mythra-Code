// Which GitHub repository a remote's URL is, whatever way it's written.

export const GITHUB_SITE = "https://github.com";

export interface GitHubRepo {
  host: string;
  owner: string;
  name: string;
}

// quirk: GIT-052
/**
 * The repository `owner/name` on `host`; null when GitHub has no such names. An owner has letters, digits
 * and dashes, and an underscore for a company's managed accounts; a repository's name also has dots. So
 * `..`, an escape (`%2e`) or a query never gets into an address made of them.
 */
export function gitHubRepo(host: string, owner: string, name: string): GitHubRepo | null {
  if (!/^[A-Za-z0-9_-]+$/.test(owner)) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(name) || /^\.\.?$/.test(name)) return null;
  return { host, owner, name };
}

/**
 * `owner/name` on a GitHub host, from an https, ssh or scp-style URL; null for anything else. `site` is
 * where Mythra signs in, for a stand-in on this computer.
 */
export function parseGitHubUrl(url: string, site = GITHUB_SITE): GitHubRepo | null {
  if (url.startsWith(`${site}/`)) {
    const [owner = "", name = "", more] = url.slice(site.length + 1).split("/");
    return more ? null : gitHubRepo(new URL(site).host, owner, name.replace(/\.git$/i, ""));
  }
  const m =
    /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(
      url,
    ) ?? /^(?:[^@/]+@)?([^/:]+):([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
  if (!m) return null;
  const [, host = "", owner = "", name = ""] = m;
  if (!/github/i.test(host)) return null;
  // `ssh.github.com` is GitHub's SSH on port 443.
  const at = host.toLowerCase().replace(/^(www|ssh)\.(?=github\.com$)/, "");
  return gitHubRepo(at, owner, name);
}

/** The repository's address over https, without a user or a token; null when it isn't on `site`. */
export function siteUrl(url: string, site: string): string | null {
  const repo = parseGitHubUrl(url, site);
  return repo?.host === new URL(site).host ? `${site}/${repo.owner}/${repo.name}.git` : null;
}

/** Mythra's sign-in to GitHub, as Git commands use it. Neither method throws. */
export interface GitHubAccess {
  /** `https://github.com`: the token is only ever offered there. */
  site: string;
  /** A token that works for a while yet; null when Mythra isn't signed in. */
  token(): Promise<string | null>;
  /** GitHub refused `token`: a new one, or null when the sign-in has ended. */
  renew(token: string): Promise<string | null>;
}

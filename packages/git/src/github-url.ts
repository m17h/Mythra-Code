// Which GitHub repository a remote's URL is, whatever way it's written.

export const GITHUB_SITE = "https://github.com";

export interface GitHubRepo {
  host: string;
  owner: string;
  name: string;
}

/**
 * `owner/name` on a GitHub host, from an https, ssh or scp-style URL; null for anything else. `site` is
 * where Mythra signs in, for a stand-in on this computer.
 */
export function parseGitHubUrl(url: string, site = GITHUB_SITE): GitHubRepo | null {
  if (url.startsWith(`${site}/`)) {
    const [owner = "", name = "", more] = url.slice(site.length + 1).split("/");
    const repo = name.replace(/\.git$/i, "");
    return owner && repo && !more ? { host: new URL(site).host, owner, name: repo } : null;
  }
  const m =
    /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(
      url,
    ) ?? /^(?:[^@/]+@)?([^/:]+):([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
  if (!m) return null;
  const [, host = "", owner = "", name = ""] = m;
  if (!/github/i.test(host) || owner === "" || name === "") return null;
  // `ssh.github.com` is GitHub's SSH on port 443.
  return { host: host.toLowerCase().replace(/^(www|ssh)\.(?=github\.com$)/, ""), owner, name };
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

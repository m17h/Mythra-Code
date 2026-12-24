// The sign-in of one network command, all in its environment.
import type { Entry } from "./network-config.ts";
import type { Env } from "./run.ts";

const TOKEN = "MYTHRA_GITHUB_TOKEN";

export interface SignIn {
  env: Env;
  entries: Entry[];
}

// quirk: GIT-036
/**
 * Signs one command in. The credential helper's text only names the variable the token is in, so the
 * token is on no command line and in no file. It answers `get`, and ignores `store` and `erase`. The
 * remote's configured `urls` all become `to`, its address over https.
 */
export function signedIn(site: string, token: string, urls: readonly string[], to: string): SignIn {
  const helper = `credential.${site}.helper`;
  const answer = `printf 'username=x-access-token\\npassword=%s\\n' "$${TOKEN}"`;
  const env: Env = {
    [TOKEN]: token,
    // Git's own traces hide what's in the Authorization header, unless this says otherwise.
    GIT_TRACE_REDACT: "1",
    // quirk: GIT-051
    // Only the site's own protocol: no SSH, remote helper or local path that the project's config names.
    GIT_ALLOW_PROTOCOL: new URL(site).protocol.slice(0, -1),
    // Git LFS doesn't look at that one. This says no in words that `refusal` knows.
    GIT_SSH_COMMAND: "f() { echo 'Authentication required' >&2; false; }; f",
  };
  const entries: Entry[] = [
    // The empty one first drops all other helpers, for any host, so none is asked and none keeps the
    // token. A command that needs one for another host runs again without the token.
    ["credential.helper", ""],
    [helper, `!f() { if test "$1" = get; then ${answer}; fi; }; f`],
    // quirk: GIT-039
    // A hook is the project's own code, and it would have the token in its environment. So would the
    // maintenance a fetch leaves running.
    ["core.hooksPath", "/dev/null"],
    ["maintenance.auto", "false"],
    ["gc.auto", "0"],
    // More programs that a project's config can name (GIT-051).
    ["core.alternateRefsCommand", ":"],
    ["push.gpgSign", "false"],
    // The longest `insteadOf` wins, so the whole URL beats the user's own rules (to SSH, say).
    ...urls.flatMap((url): Entry[] => [
      [`url.${to}.insteadOf`, url],
      [`url.${to}.pushInsteadOf`, url],
    ]),
    // Git LFS would find this out by itself, and write it to the repository's config.
    [`lfs.${to}/info/lfs.access`, "basic"],
  ];
  return { env, entries };
}

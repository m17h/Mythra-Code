// After Add project: what Mythra did to the folder's Git, when there's something to say about it. Every
// file the first commit left out is named here, since a thread's own copy won't have it.
import { Icon } from "../ui/Icon.tsx";
import styles from "./GitSetupOutcome.module.css";
import { type GitAdded, leftOutWhy } from "./gitSetup.ts";
import { Calm, Group, Problem } from "./parts.tsx";

/** Whether the user should see it before going on; a repository made without a hitch is only a toast. */
export const needsReading = (g: GitAdded): boolean =>
  g.wholeRepository !== undefined || Boolean(g.setup && (g.setup.problem || g.setup.leftOutCount));

export function GitSetupOutcome({ added }: { added: GitAdded }) {
  const { setup, wholeRepository } = added;
  if (!needsReading(added)) return null;
  if (wholeRepository !== undefined) {
    return (
      <Group title="The whole repository is the project">
        <Calm>
          The folder you chose is inside the Git repository {wholeRepository}, so agents see and
          change all of it.
        </Calm>
      </Group>
    );
  }
  if (!setup) return null;
  if (setup.problem) {
    return (
      <Group title="Your project is ready, but without its own copies yet">
        <Problem text={setup.problem} />
      </Group>
    );
  }
  const more = setup.leftOutCount - setup.leftOut.length;
  return (
    <Group title="Git is set up, and some files were left out">
      <Calm>
        Mythra made a repository here with a first commit of{" "}
        {setup.files === 1 ? "1 file" : `${setup.files} files`}
        {setup.wroteIgnore && ", and a .gitignore"}. These stay in your folder but aren't committed,
        so a thread's own copy won't have them:
      </Calm>
      <ul className={styles.left}>
        {setup.leftOut.map((f) => (
          <li key={f.path}>
            <Icon name={f.reason === "repository" ? "folder" : "file"} size={14} />
            <span className={styles.path} data-tip-overflow="">
              {f.path}
            </span>
            <span className={styles.why}>{leftOutWhy(f)}</span>
          </li>
        ))}
        {more > 0 && <li className={styles.why}>and {more} more</li>}
      </ul>
    </Group>
  );
}

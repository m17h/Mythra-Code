import { Icon } from "../timeline/icons.tsx";
import styles from "./Receipt.module.css";

const SHOWN = 3;

/** The repositories inside the checkout that the turn changed: the engine says which. */
export function NestedRepos({ folders }: { folders: readonly string[] | undefined }) {
  if (!folders?.length) return null;
  const shown = folders.slice(0, SHOWN);
  const more = folders.length - shown.length;
  const one = folders.length === 1;
  return (
    <p className={styles.nested}>
      <Icon name="info" size={14} className={styles.staleIcon} />
      <span title={folders.join("\n")}>
        Undo can't restore changes inside{" "}
        {shown.map((f, i) => (
          <span key={f}>
            {i > 0 && (i === shown.length - 1 && more === 0 ? " and " : ", ")}
            <code>{f}</code>
          </span>
        ))}
        {more > 0 && ` and ${more} more`}:{" "}
        {one ? "it's a Git repository of its own." : "they're Git repositories of their own."}
      </span>
    </p>
  );
}

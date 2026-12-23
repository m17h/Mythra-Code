// A Keep whose commit landed while Git's index couldn't be updated, on the Receipt too: its notice scrolls
// away with the conversation, and committing before Keep is finished would undo the kept work. Only what
// the engine put on that notice; it goes when the engine says it's done.
import { type EntityOf, selectThreadItems } from "@mythra/client";
import { useSelector } from "../data/hooks.ts";
import { NoticeFix } from "../git/NoticeFix.tsx";
import type { ItemOf } from "../timeline/rows.ts";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import styles from "./Land.module.css";
import rc from "./Receipt.module.css";

export function UnfinishedKeep({ thread }: { thread: EntityOf<"thread"> }) {
  const item = useSelector((s) =>
    selectThreadItems(s, thread.id).items.findLast(
      (i): i is ItemOf<"notice"> => i.type === "notice" && i.unfinishedKeep !== undefined,
    ),
  );
  if (!item) return null;
  return (
    <section className={rc.sec} aria-labelledby="rc-unfinished-keep">
      <h2 className={rc.secHead} id="rc-unfinished-keep">
        Keep isn't finished
      </h2>
      <div className={rc.rows}>
        <div className={`${styles.line} ${styles.tall}`}>
          <StateGlyph kind="failed" label="Not finished" />
          <span className={styles.lineText} role="status">
            {item.text}
            <NoticeFix item={item} />
          </span>
        </div>
      </div>
    </section>
  );
}

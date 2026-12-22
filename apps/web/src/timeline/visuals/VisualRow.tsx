// A `mythra_show` visual in the conversation: its content rides in the item or, when large, in a blob.
// One the agent updated shows its newest version, and its toolbar says so and steps back through the
// older ones.
import { useState } from "react";
import { useClient } from "../../data/hooks.ts";
import { useTimelineEnv } from "../context.ts";
import { Icon } from "../icons.tsx";
import type { ItemOf } from "../rows.ts";
import row from "../timeline.module.css";
import { useVisualContent } from "./content.ts";
import { VisualFrame } from "./VisualFrame.tsx";
import { readVersion, versionOf } from "./versions.ts";
import styles from "./visuals.module.css";

type Visual = ItemOf<"visual">;

export function VisualRow({
  item,
  versions,
}: {
  item: Visual;
  versions?: readonly Visual[] | undefined;
}) {
  const client = useClient();
  // An older version, while you look at it. A new update shows the newest again.
  const [older, setOlder] = useState<{ latest: string; item: Visual }>();
  const [failed, setFailed] = useState(false);
  const shown = older?.latest === item.id ? older.item : item;
  const content = useVisualContent(shown);
  const last = versionOf(item);
  const at = versionOf(shown);

  const go = async (n: number) => {
    setFailed(false);
    const next =
      n === last ? item : await readVersion(client, versions ?? [item], n).catch(() => {});
    if (next) setOlder(next === item ? undefined : { latest: item.id, item: next });
    else setFailed(true);
  };

  const steps = last > 1 && (
    <span className={styles.versions}>
      <button
        type="button"
        className={styles.ib}
        aria-label="Earlier version"
        title="Earlier version"
        disabled={at === 1}
        onClick={() => void go(at - 1)}
      >
        <Icon name="chevronLeft" size={14} />
      </button>
      <span aria-live="polite">{at === last ? "Updated" : `Version ${at} of ${last}`}</span>
      <button
        type="button"
        className={styles.ib}
        aria-label="Later version"
        title="Later version"
        disabled={at === last}
        onClick={() => void go(at + 1)}
      >
        <Icon name="chevron" size={14} />
      </button>
    </span>
  );
  // Said under it as well, without the pointer: it isn't what the agent means now.
  const note =
    at < last ? (
      <p className={styles.note}>
        An earlier version ({at} of {last}).{" "}
        <button type="button" className={styles.linkish} onClick={() => void go(last)}>
          Show the latest
        </button>
      </p>
    ) : failed ? (
      <p className={styles.note}>That version couldn't be read.</p>
    ) : null;

  return (
    <VisualFrame
      key={shown.id}
      frameKey={shown.id}
      kind={shown.kind}
      title={shown.title}
      content={content.value ?? null}
      preferredHeight={shown.height}
      loadError={content.error}
      row
      tools={steps}
      note={note}
    />
  );
}

/** Where a visual was before a later turn updated it. */
export function UpdatedLine({ item, latest }: { item: Visual; latest: Visual }) {
  const env = useTimelineEnv();
  return (
    <div className={row.rec}>
      <Icon name="image" className={row.recIcon} />
      <span className={row.recText}>
        {env.stills ? (
          item.title
        ) : (
          <button
            type="button"
            className={styles.linkish}
            onClick={() => env.viewer.open(latest.id)}
          >
            {item.title}
          </button>
        )}{" "}
        was updated later in this conversation
      </span>
    </div>
  );
}

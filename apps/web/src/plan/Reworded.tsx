import { plain } from "./names.ts";
import styles from "./Tick.module.css";

/** An item's text as it was sent and as it is now, with the words that differ marked in both. */
export function Reworded({ was, now, name }: { was: string; now: string; name: string }) {
  const sent = plain(was).split(" ");
  const said = plain(now).split(" ");
  return (
    <dl className={styles.words}>
      <dt>Sent as</dt>
      <dd>
        <Marked words={sent} other={said} tone="was" />
      </dd>
      <dt>Now {name}</dt>
      <dd>
        <Marked words={said} other={sent} tone="now" />
      </dd>
    </dl>
  );
}

/** Marks what's between the words both texts begin with and the words both end with. */
function Marked({
  words,
  other,
  tone,
}: {
  words: readonly string[];
  other: readonly string[];
  tone: "was" | "now";
}) {
  const most = Math.min(words.length, other.length);
  let start = 0;
  while (start < most && words[start] === other[start]) start++;
  let end = 0;
  while (end < most - start && words.at(-1 - end) === other.at(-1 - end)) end++;
  const differ = words.slice(start, words.length - end).join(" ");
  return (
    <>
      {words.slice(0, start).join(" ")}{" "}
      {differ && (
        <mark className={styles.mark} data-tone={tone}>
          {differ}
        </mark>
      )}{" "}
      {words.slice(words.length - end).join(" ")}
    </>
  );
}

import type { ReactNode } from "react";
import styles from "./Plan.module.css";

const LINK = /!?\[([^\]]*)\]\([^)]*\)/g;
const MARKED = /(`[^`]+`|\*\*.+?\*\*|__.+?__)/;

/**
 * What an item or a heading says, on a row: its ID first, code and bold drawn as such, and a link as
 * its words, since the row itself is what you click.
 */
export function ItemText({ id, text }: { id?: string | null | undefined; text: string }) {
  return (
    <>
      {id && <b className={styles.id}>{id} </b>}
      {parts(text.replace(LINK, "$1"))}
    </>
  );
}

function parts(text: string): ReactNode[] {
  return text.split(MARKED).map((part, i) => {
    // biome-ignore-start lint/suspicious/noArrayIndexKey: the parts of one text never reorder
    if (/^`[^`]+`$/.test(part)) {
      return (
        <code key={i} className={styles.code}>
          {part.slice(1, -1)}
        </code>
      );
    }
    if (/^(\*\*|__).+\1$/.test(part)) return <b key={i}>{parts(part.slice(2, -2))}</b>;
    // biome-ignore-end lint/suspicious/noArrayIndexKey: the parts of one text never reorder
    return part;
  });
}

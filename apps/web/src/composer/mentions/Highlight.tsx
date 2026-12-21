// The picked mentions in the field, drawn as chips: a copy of the text behind the field, transparent
// but for each mention's fill. It sets the same type, padding and wrapping as the field, and follows
// its scrolling and the width its scrollbar takes.
import { Fragment, type RefObject, useLayoutEffect, useRef } from "react";
import styles from "../Composer.module.css";
import { mentionRanges } from "./tokens.ts";

export function Highlight({
  field,
  text,
  picked,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  text: string;
  picked: ReadonlySet<string>;
}) {
  const mirror = useRef<HTMLDivElement>(null);
  const ranges = picked.size ? mentionRanges(text, picked) : [];
  const shown = ranges.length > 0;

  useLayoutEffect(() => {
    const el = field.current;
    const copy = mirror.current;
    if (!shown || !el || !copy) return;
    const follow = () => {
      copy.style.right = `${el.offsetWidth - el.clientWidth}px`;
      copy.scrollTop = el.scrollTop;
    };
    follow();
    el.addEventListener("scroll", follow);
    const size = new ResizeObserver(follow);
    size.observe(el);
    return () => {
      el.removeEventListener("scroll", follow);
      size.disconnect();
    };
  }, [field, shown]);

  if (!shown) return null;
  const parts = [];
  let at = 0;
  for (const [from, to] of ranges) {
    parts.push(
      <Fragment key={from}>
        {text.slice(at, from)}
        <mark className={styles.mention}>{text.slice(from, to)}</mark>
      </Fragment>,
    );
    at = to;
  }
  return (
    <div ref={mirror} className={styles.mirror} aria-hidden="true">
      {parts}
      {/* A last empty line still counts, as it does in the field. */}
      {`${text.slice(at)}​`}
    </div>
  );
}

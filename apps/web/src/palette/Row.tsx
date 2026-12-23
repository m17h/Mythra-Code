// One result: a line with its name, or a message that was found, with its thread over what was said.
import type { MouseEvent } from "react";
import { Kbd } from "../ui/Button.tsx";
import styles from "./Palette.module.css";
import { type Mark, markParts } from "./rank.ts";
import type { PaletteItem } from "./types.ts";

function Marked({ text, marks }: { text: string; marks: readonly Mark[] }) {
  let at = 0;
  return (
    <>
      {markParts(text, marks).map((part) => {
        const key = at;
        at += part.text.length;
        return part.mark ? <mark key={key}>{part.text}</mark> : <span key={key}>{part.text}</span>;
      })}
    </>
  );
}

export function PaletteRow({
  id,
  item,
  marks,
  active,
  onPoint,
  onClick,
}: {
  id: string;
  item: PaletteItem;
  marks: readonly Mark[];
  active: boolean;
  onPoint: () => void;
  onClick: (e: MouseEvent) => void;
}) {
  const { message } = item;
  const name = (
    <>
      <span className={styles.label}>
        <Marked text={item.label} marks={marks} />
      </span>
      {item.sub && <span className={styles.sub}>{item.sub}</span>}
    </>
  );
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the field owns the keys (aria-activedescendant)
    <div
      id={id}
      role="option"
      tabIndex={-1}
      aria-selected={active}
      aria-disabled={item.primary.disabled ? true : undefined}
      data-active={active || undefined}
      data-message={message ? "" : undefined}
      className={styles.row}
      onPointerMove={onPoint}
      onClick={onClick}
    >
      <span className={styles.glyph}>{item.icon}</span>
      {message ? (
        <span className={styles.message}>
          <span className={styles.from}>{name}</span>
          <span className={styles.said}>
            <span className={styles.who}>{message.who}: </span>
            <Marked text={message.snippet} marks={message.marks} />
          </span>
        </span>
      ) : (
        name
      )}
      <span className={styles.end}>{item.keys ? <Kbd keys={item.keys} /> : item.meta}</span>
    </div>
  );
}

// What Ctrl+K offers over the Inbox (M4.6): the selected item's answers and actions, each with its
// key, and the page's shortcuts. Elsewhere it offers none of them.
import { useRef } from "react";
import { type CurrentInbox, currentInbox } from "../inbox/current.ts";
import { HELP_KEY, ROW_KEYS, type RowAction } from "../inbox/keys.ts";
import { ACTION_ICON, actionLabel } from "../inbox/RowMenu.tsx";
import { Icon } from "../ui/Icon.tsx";
import type { PaletteItem } from "./types.ts";

/** In the order they're offered: what the footer says Enter does, and other words that find it. */
const OFFERED: readonly [action: RowAction, verb: string, ...words: string[]][] = [
  ["receipt", "open", "review", "inbox"],
  ["thread", "open", "inbox"],
  ["land", "choose how", "merge", "pull request", "inbox"],
  ["pin", "pin", "keep on top", "inbox"],
  ["up", "move", "reorder", "order", "inbox"],
  ["down", "move", "reorder", "order", "inbox"],
  ["archive", "archive", "put away", "inbox"],
];

/**
 * Only the request that was selected when the palette opened can be answered from it: if somebody
 * else answers that one meanwhile, the next one's Allow never takes its place under the cursor.
 */
function useAnswers(inbox: CurrentInbox | null): PaletteItem[] {
  const card = inbox?.card() ?? null;
  const asked = useRef(card?.id);
  if (!card || card.id !== asked.current) return [];
  return ([card.allow, card.deny] as const).flatMap((answer, i): PaletteItem[] =>
    answer
      ? [
          {
            id: `action:inbox-answer:${card.id}:${i}`,
            group: "Actions",
            label: answer.label,
            sub: card.about || inbox?.row?.title,
            icon: <Icon name={i === 0 ? "check" : "x"} size={16} />,
            keys: i === 0 ? "Ctrl+Enter" : "Ctrl+Backspace",
            keywords: ["answer", "request", "inbox", ...(i === 0 ? ["approve"] : ["reject"])],
            suggested: true,
            primary: { label: answer.label.toLowerCase(), run: answer.run },
          },
        ]
      : [],
  );
}

export function useInboxItems(): PaletteItem[] {
  const inbox = currentInbox();
  const answers = useAnswers(inbox);
  if (!inbox) return [];
  const { row, pinned } = inbox;
  const items = row
    ? OFFERED.map(([id, verb, ...keywords]): PaletteItem => {
        const off = inbox.off(row, id);
        return {
          id: `action:inbox-${id}`,
          group: "Actions",
          label: actionLabel(row, id, pinned),
          sub: row.title,
          icon: <Icon name={ACTION_ICON[id]} size={16} />,
          keys: ROW_KEYS[id],
          keywords,
          suggested: off === null,
          primary: {
            label: id === "pin" && pinned ? "unpin" : verb,
            run: () => inbox.act(row, id),
            disabled: off ?? undefined,
          },
        };
      })
    : [];
  // After the two that open it, so Ctrl+K and Enter never allow anything by reflex.
  items.splice(2, 0, ...answers);
  items.push({
    id: "action:inbox-keys",
    group: "Actions",
    label: "Inbox shortcuts",
    icon: <Icon name="keyboard" size={16} />,
    keys: HELP_KEY,
    keywords: ["keyboard", "keys", "help"],
    suggested: true,
    primary: { label: "open", run: inbox.showKeys },
  });
  return items;
}

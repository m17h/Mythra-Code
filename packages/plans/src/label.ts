// How an item starts: its ID, `[P]` and tags, in any order, e.g. `M0.8 [P] (PC) Spike: …`. They count
// only there; the same words later in the sentence are just text.

export interface ItemLabel {
  id: string | null;
  parallel: boolean;
  tags: string[];
  text: string;
}

/** `M5.1`, `P2`, `ABC-123` or `1.2.3`, bold or not, with a colon or dash after it or none. */
const ID =
  /^(\*\*|__)?([A-Z]{1,4}\d+(?:\.\d+)*[a-z]?|[A-Z][A-Z0-9]*-\d+|\d+(?:\.\d+)+)(\*\*|__)?[:.)]?(\*\*|__)?(?:\s+(?:[–—-]\s+)?|$)/;
/** Not `[P](url)`, which is a link. */
const PARALLEL = /^\[P\](?:\s+|$)/;
const TAGS = /^\(([^()]{1,80})\)(?:\s+|$)/;

export function readLabel(line: string): ItemLabel {
  const label: ItemLabel = { id: null, parallel: false, tags: [], text: line };
  for (;;) {
    const before = label.text;
    const id = label.id === null ? ID.exec(label.text) : null;
    if (id) {
      label.id = id[2] as string;
      // `**M5.1 Parser.** text`: the bold goes on past the ID, so its opening stays with the text.
      const opened = id[1] !== undefined && id[3] === undefined && id[4] === undefined;
      label.text = (opened ? id[1] : "") + label.text.slice(id[0].length);
    }
    const parallel = PARALLEL.exec(label.text);
    if (parallel) {
      label.parallel = true;
      label.text = label.text.slice(parallel[0].length);
    }
    const tags = TAGS.exec(label.text);
    if (tags) {
      const said = (tags[1] as string).split(/[,;]/).map((t) => t.trim());
      label.tags.push(...said.filter((t) => t !== ""));
      label.text = label.text.slice(tags[0].length);
    }
    if (label.text === before) return label;
  }
}

// What a plan file says, as the parser reads it (parse.ts).

export interface PlanSection {
  /** The heading as written, e.g. `M5 · Plans`. */
  title: string;
  /** 1 to 6. */
  level: number;
  /** 1-based. */
  line: number;
  /** The headings it sits under and its own, outermost first, without the document's title. */
  path: string[];
  /** The first paragraph under the heading, on one line (`Deliverable: …`); "" when none. */
  intro: string;
}

export interface PlanItem {
  /** Names the item in this version of the plan: its ID when only one item has it. */
  key: string;
  /** The ID it's written with, e.g. `M5.1`. */
  id: string | null;
  /** `[P]`: can run beside the others marked so. */
  parallel: boolean;
  /** Leading `(PC)` or `(Mac, after the green light)`, split at commas and semicolons. */
  tags: string[];
  checked: boolean;
  /** Its own text on one line, without the ID, `[P]` and tags. */
  text: string;
  /** What is indented under it, as written: notes and sub-items. "" when none. */
  body: string;
  /** Of everything it says (sub-items too), whichever boxes are ticked and however it's wrapped. */
  digest: string;
  /** Index in `Plan.sections`; null before the first heading. */
  section: number | null;
  /** Index in `Plan.items` of the item it's nested in. */
  parent: number | null;
  /** 1-based, first and last. */
  line: number;
  endLine: number;
  /** Offset in the source of the character between its brackets. */
  mark: number;
}

export interface Plan {
  /** Of the whole file: the version these items were read from. */
  revision: string;
  /** The first level 1 heading. */
  title: string | null;
  sections: PlanSection[];
  items: PlanItem[];
}

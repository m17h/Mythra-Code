// What a timeline row is. rows.ts builds them from the thread; versionRows.ts joins updated visuals.
import type { EntityOf } from "@mythra/client";
import type { Native } from "../agents/model.ts";

export type Item = EntityOf<"item">;
export type Turn = EntityOf<"turn">;
export type Child = EntityOf<"childTask">;
export type Launch = EntityOf<"threadLaunch">;
// Store types are Lenient: every discriminant also allows "unknown" (a newer engine's value).
export type ItemOf<T extends string> = Extract<Item, { type: T | "unknown" }>;
export type WorkItem = ItemOf<"tool"> | ItemOf<"reasoning">;

export type Row =
  | { kind: "user"; key: string; item: ItemOf<"user"> }
  /** What Mythra passed to the agent from its agents during one turn, oldest first. */
  | { kind: "updates"; key: string; items: readonly ItemOf<"user">[] }
  | { kind: "run"; key: string; turn: Turn | undefined; work: readonly WorkItem[] }
  | { kind: "text"; key: string; item: ItemOf<"assistant"> }
  /** `versions`: all of them, oldest first, once there's more than one. `item` is the newest. */
  | {
      kind: "visual";
      key: string;
      item: ItemOf<"visual">;
      versions?: readonly ItemOf<"visual">[];
    }
  /** Where a visual was before a later turn updated it: a line that leads to it. */
  | { kind: "updated"; key: string; item: ItemOf<"visual">; latest: ItemOf<"visual"> }
  | { kind: "image"; key: string; item: ItemOf<"image"> }
  | { kind: "notice"; key: string; item: ItemOf<"notice"> }
  | { kind: "request"; key: string; item: ItemOf<"request"> }
  | { kind: "report"; key: string; item: ItemOf<"report"> }
  | { kind: "agents"; key: string; children: readonly Child[] }
  | { kind: "native"; key: string; item: Native }
  | { kind: "launched"; key: string; launches: readonly Launch[] }
  | { kind: "ended"; key: string; turn: Turn }
  | { kind: "unknown"; key: string; item: Item };

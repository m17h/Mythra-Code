import type { EntityOf } from "@mythra/client";
import { useState } from "react";
import land from "../receipt/Land.module.css";
import { useTask } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { nameOf } from "./names.ts";
import { TickDialog, type Ticking } from "./TickDialog.tsx";

/** On a landed attempt's Receipt: the plan item it was sent from, ticked or still waiting for that. */
export function PlanTickRow({ thread }: { thread: EntityOf<"thread"> }) {
  const task = useTask(thread.taskId);
  const [ticking, setTicking] = useState<Ticking | null>(null);
  const from = task?.planItem;
  if (!from || thread.land?.state !== "landed") return null;
  const name = nameOf({ id: from.item.id ?? null, text: from.item.text });
  const { settled } = from;
  const ticked = settled?.as === "ticked";
  return (
    <div className={land.line}>
      <StateGlyph kind={ticked ? "done" : "unverified"} label="" />
      <span className={land.lineText} role="status">
        {!settled
          ? `${name} isn't ticked in ${from.path} yet.`
          : ticked
            ? `Ticked ${name} in ${from.path}${settled.commit ? ` as ${settled.commit.slice(0, 7)}` : ""}.`
            : `You left ${name} open in ${from.path}.`}
      </span>
      {!settled && (
        <Button size="sm" onClick={() => setTicking({ taskId: String(task.id), name })}>
          Tick it…
        </Button>
      )}
      <TickDialog item={ticking} onClose={() => setTicking(null)} />
    </div>
  );
}

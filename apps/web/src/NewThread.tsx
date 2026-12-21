import type { EntityOf } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { NewThreadComposer } from "./composer/NewThreadComposer.tsx";

// The new-thread page (routes/NewThreadPage.tsx, M2.7) draws the logo, the title and the project
// chip; this is only the composer that sends the first message (M2.9).
export function NewThread({
  project,
  open,
}: {
  /** Null: a chat (no project). */
  project: EntityOf<"project"> | null;
  open: (id: ThreadId, projectId: string) => void;
}) {
  return <NewThreadComposer project={project} open={open} />;
}

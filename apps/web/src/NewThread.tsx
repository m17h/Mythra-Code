import type { EntityOf } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { AnimatedMythraLogo } from "./brand/AnimatedMythraLogo.tsx";
import { NewThreadComposer } from "./composer/NewThreadComposer.tsx";

// The new-thread screen's layout and context row are M2.7's; the composer is M2.9's.
export function NewThread({
  project,
  open,
}: {
  project: EntityOf<"project">;
  open: (id: ThreadId) => void;
}) {
  return (
    <div className="mx-auto flex max-w-(--measure) flex-col items-center gap-6 pt-12">
      <AnimatedMythraLogo />
      <h1 className="text-display font-semibold">What should we build?</h1>
      <NewThreadComposer
        project={project}
        open={open}
        context={
          <p className="px-1 pt-2 text-meta text-fg-3">
            {project.name} · {project.kind === "git" ? "New worktree" : "Project folder"}
          </p>
        }
      />
    </div>
  );
}

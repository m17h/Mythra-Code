import type { EntityOf } from "@mythra/client";
import { selectConnection } from "@mythra/client";
import { ProjectId } from "@mythra/protocol";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useProjects, useSelector } from "../data/hooks.ts";
import { useCapability } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useBoard, usePlans } from "./data.ts";
import { planPath } from "./nav.ts";
import styles from "./Plan.module.css";
import { PlanView } from "./PlanView.tsx";

/**
 * A project's plan as a board (product.md §2.23, screens.md › Plan): what's left to do, what agents
 * have and what's done. Items are picked here and sent to agents, each in a worktree of its own, and
 * ticked once their work landed. `?file=` names one of several plans.
 */
export function PlanPage() {
  const params = useParams({ strict: false }) as { projectId: string };
  const { file } = useSearch({ strict: false }) as { file?: string };
  const { projects, status } = useProjects();
  const ready = useSelector(selectConnection).phase === "ready";
  const served = useCapability("plans");
  const id = ProjectId.safeParse(params.projectId);
  const project = id.success ? projects.get(id.data) : undefined;
  if (project && (served || !ready)) {
    return <ProjectPlan key={project.id} project={project} file={file} />;
  }
  if (ready && !served) {
    return <Calm title="This engine can't read plans yet" text="Update Mythra Code to use them." />;
  }
  if (id.success && status?.phase !== "live") return <Loading />;
  return <Calm title="There's no such project" text="It may have been removed from Mythra." />;
}

function ProjectPlan({
  project,
  file,
}: {
  project: EntityOf<"project">;
  file: string | undefined;
}) {
  const navigate = useNavigate();
  const id = project.id as ProjectId;
  const plans = usePlans(id);
  const list = plans.data?.plans ?? [];
  const board = useBoard(id, file ?? list[0]?.path);

  if (board.data) {
    return (
      <PlanView
        key={board.data.path}
        project={project}
        board={board.data}
        plans={list}
        threads={board.threads}
        refresh={board.refresh}
        // Shown with what was read last: the file was moved, or the engine is away.
        problem={board.error}
      />
    );
  }
  const error = board.error ?? plans.error;
  if (error !== undefined) {
    return (
      <Calm title="Mythra couldn't read the plan" text={error}>
        <Button
          onClick={() => {
            plans.refresh();
            board.refresh();
          }}
        >
          Try again
        </Button>
        {file !== undefined && (
          <Button onClick={() => void navigate(planPath(project.id))}>Find the plan</Button>
        )}
      </Calm>
    );
  }
  if (plans.data && list.length === 0 && file === undefined) {
    return (
      <Calm
        title={`${project.name} has no plan yet`}
        text="A plan is a Markdown file with checkbox items, such as PLAN.md. Add one, and its items show up here, ready to send to agents."
      >
        <Button
          icon="compose"
          onClick={() => void navigate({ to: "/new", search: { project: project.id } })}
        >
          New thread
        </Button>
      </Calm>
    );
  }
  return <Loading />;
}

/** Nothing to show, said calmly, with a way on. */
function Calm({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className={styles.calm} role="status">
      <Icon name="board" size={32} />
      <h1 className={styles.calmTitle}>{title}</h1>
      <p>{text}</p>
      {children && <div className={styles.calmActs}>{children}</div>}
    </div>
  );
}

function Loading() {
  return (
    <div className={styles.page} role="status" aria-busy="true" aria-label="Reading the plan">
      <div className={styles.head}>
        <span className={styles.bar} data-wide="" />
      </div>
      <div className={styles.board}>
        {[0, 1, 2].map((n) => (
          <div key={n} className={styles.waiting}>
            <span className={styles.bar} />
            <span className={styles.bar} data-wide="" />
            <span className={styles.bar} data-wide="" />
          </div>
        ))}
      </div>
    </div>
  );
}

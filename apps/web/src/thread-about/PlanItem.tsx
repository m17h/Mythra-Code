import type { EntityOf } from "@mythra/client";
import { useNavigate } from "@tanstack/react-router";
import { ItemText } from "../plan/ItemText.tsx";
import { planPath } from "../plan/nav.ts";
import styles from "./about.module.css";

/** The plan item this thread was sent to do, and the way to its board. */
export function PlanItem({
  item: { path, item, settled },
  projectId,
  close,
}: {
  item: NonNullable<EntityOf<"task">["planItem"]>;
  projectId: string;
  close: () => void;
}) {
  const navigate = useNavigate();
  return (
    <section className={styles.sec} aria-label="Plan item">
      <div className={styles.secHead}>
        <span>Plan item</span>
        <button
          type="button"
          className={styles.linkBtn}
          onClick={() => {
            close();
            void navigate(planPath(projectId, path));
          }}
        >
          Open the plan
        </button>
      </div>
      <div className={styles.row}>
        <div className={styles.main}>
          <div className={styles.t}>
            <ItemText id={item.id} text={item.text} />
          </div>
          <div className={styles.d}>
            {path}
            {settled && (settled.as === "ticked" ? " · ticked" : " · left open")}
          </div>
        </div>
      </div>
    </section>
  );
}

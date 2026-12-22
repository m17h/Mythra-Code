// The attempts a Receipt's task has (M4.3), one letter each in the order they started, with the
// model and where each stands; this Receipt's own is marked. Another one opens its Receipt, or its
// thread while it has none. Only shown once there are two; M4.5 sets their evidence side by side.
import type { EntityOf } from "@mythra/client";
import { useNavigate } from "@tanstack/react-router";
import { agentName } from "../composer/binding.ts";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useModels } from "../composer/useModels.ts";
import { threadGlyph } from "../frame/threads.ts";
import { receiptPath } from "../receipt/path.ts";
import { threadPath } from "../routes/nav.ts";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import styles from "./attempts.module.css";
import { attemptState } from "./data.ts";

type Thread = EntityOf<"thread">;

export function AttemptRow({
  attempts,
  current,
}: {
  attempts: readonly Thread[];
  current: string;
}) {
  const navigate = useNavigate();
  const models = useModels([...new Set(attempts.map((t) => t.binding.provider))]);
  if (attempts.length < 2) return null;
  const open = (t: Thread) =>
    void navigate(
      t.latestReceiptId ? receiptPath(t.projectId, t.id) : threadPath(t.projectId, t.id),
    );
  return (
    <nav className={styles.row} aria-label="Attempts at this task">
      {attempts.map((t) => {
        const glyph = threadGlyph(t);
        return (
          <button
            key={t.id}
            type="button"
            className={styles.attempt}
            aria-current={t.id === current ? "page" : undefined}
            onClick={() => t.id !== current && open(t)}
          >
            <span className={styles.letter}>{t.label}</span>
            <ProviderLogo provider={{ id: t.binding.provider }} />
            <span className={styles.model}>
              {agentName(models.get(t.binding.provider), t.binding.model)}
            </span>
            {glyph && <StateGlyph kind={glyph} label="" />}
            <span className={styles.state}>{attemptState(t)}</span>
          </button>
        );
      })}
    </nav>
  );
}

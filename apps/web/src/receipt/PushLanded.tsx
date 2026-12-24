// After "Merge into my branch": how the branch it landed in compares with GitHub now, and "Push to
// GitHub" while it has commits GitHub doesn't. Land itself never pushes it; the user does, here.
import type { ProjectId } from "@mythra/protocol";
import { canPush, placeOf, remoteWords, useProjectRemote } from "../github/remote.ts";
import { SignInHere } from "../github/SignInHere.tsx";
import { TrustHere } from "../project/TrustHere.tsx";
import { Button } from "../ui/Button.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { useToast } from "../ui/Toast.tsx";
import styles from "./Land.module.css";

export function PushLanded({ projectId, target }: { projectId: string; target: string }) {
  const r = useProjectRemote(projectId as ProjectId);
  const toast = useToast();
  const { data } = r;
  // Another branch is checked out by now, or there's nowhere to push to.
  if (!data?.remote || data.branch !== target) return null;
  const place = placeOf(data);
  const push = async () => {
    if (await r.push()) toast({ text: `Pushed ${target} to ${place}` });
  };
  const quiet = data.problem === null && data.behind === 0 && !canPush(data);
  return (
    <div
      className={r.problem || r.signIn || r.trust ? `${styles.line} ${styles.tall}` : styles.line}
    >
      <StateGlyph
        kind={quiet ? "passed" : data.problem || r.problem ? "failed" : "queued"}
        label={quiet ? "Pushed" : "Not pushed"}
      />
      <span className={styles.lineText} role="status">
        {remoteWords(data)}
        {r.problem && <span className={styles.lineProblem}>{r.problem}</span>}
        {r.signIn && (
          <span className={styles.lineAction}>
            <SignInHere onSignedIn={r.refresh} />
          </span>
        )}
        {r.trust && (
          <span className={styles.lineAction}>
            <TrustHere projectId={projectId as ProjectId} onTrusted={r.trusted} />
          </span>
        )}
      </span>
      {canPush(data) && (
        <Button
          size="sm"
          variant="key"
          busy={r.pushing}
          disabled={!r.allowed || r.pushing || r.loading}
          onClick={() => void push()}
        >
          Push to {place}
        </Button>
      )}
    </div>
  );
}

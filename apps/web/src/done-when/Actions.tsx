// What you can do about a criterion, on its own line (round 3.2, ia.md §8: one place to act): run
// its check, approve a changed script again, sign off what no check can prove, accept a failure;
// under ⋯, change it, see its history, take your word back, or remove it.
import { useSelector } from "../data/hooks.ts";
import { useThreadEntity } from "../thread-about/data.ts";
import { Icon, type IconName, Spinner } from "../ui/Icon.tsx";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import styles from "./doneWhen.module.css";
import { type Act, actsFor, ownWord, type Standing } from "./model.ts";
import { askDoneWhen } from "./open.ts";
import type { useActs } from "./useActs.ts";

const ACT: Record<Act, { icon: IconName; label: string; tip: string }> = {
  run: { icon: "restart", label: "Re-run", tip: "Run its check on the files as they are now" },
  approve: {
    icon: "check",
    label: "Approve again",
    tip: "The files it runs from changed. Approve it to let Mythra run it as it is now",
  },
  signOff: {
    icon: "signoff",
    label: "Sign off",
    tip: "Say it's met, for the files as they are now",
  },
  accept: {
    icon: "signoff",
    label: "Accept…",
    tip: "Go on with this failure. It stays marked as failed",
  },
};
const WORKING = "The agent is still working here. Decide when its turn ends";
/** A reproduction check (M4.4) never runs on the live files. */
const RUN_COPY = "Run it again on a copy of the latest Receipt's files";

export function LineActions({
  threadId,
  standing: s,
  acts,
  open,
}: {
  threadId: string;
  standing: Standing;
  acts: ReturnType<typeof useActs>;
  /** Everything but History needs an open attempt this window may decide about. */
  open: boolean;
}) {
  const { criterion } = s;
  const working = !!useThreadEntity(threadId)?.activeTurnId;
  const def = useSelector((st) =>
    criterion.checkId ? st.entities.checkDefinition.get(criterion.checkId) : undefined,
  );
  const word = ownWord(s);
  const ask = (kind: "edit" | "accept" | "history") => askDoneWhen({ threadId, kind, criterion });
  const press: Record<Act, () => void> = {
    run: () => void acts.run(),
    approve: () => void acts.approve(),
    signOff: () => void acts.signOff(),
    accept: () => ask("accept"),
  };
  return (
    <>
      {open &&
        actsFor(s, def).map((act) => {
          const { icon, label, tip } = ACT[act];
          const off = working && act !== "approve";
          const busy = acts.pending === act;
          const does = act === "run" && def?.kind === "reproduction" ? RUN_COPY : tip;
          return (
            <button
              key={act}
              type="button"
              className={styles.act}
              data-share="skip"
              data-tip={off ? WORKING : does}
              aria-disabled={off || acts.pending !== null || undefined}
              aria-busy={busy || undefined}
              onClick={() => !off && press[act]()}
            >
              {busy ? <Spinner size={12} /> : <Icon name={icon} size={12} />}
              {act === "run" && !s.verdict ? "Run check" : label}
            </button>
          );
        })}
      <Menu
        label="Criterion actions"
        align="end"
        trigger={(p) => (
          <button
            {...p}
            type="button"
            className={`${styles.act} ${styles.square}`}
            aria-label="More for this criterion"
            data-tip="More"
          >
            <Icon name="more" size={12} />
          </button>
        )}
      >
        {open && (
          <MenuItem icon="pencil" onSelect={() => ask("edit")}>
            Edit…
          </MenuItem>
        )}
        <MenuItem icon="clock" onSelect={() => ask("history")}>
          History…
        </MenuItem>
        {open && word && (
          <MenuItem icon="undo" onSelect={() => void acts.takeBack(word.id)}>
            {word.status === "signedOff"
              ? "Take back your sign-off"
              : "Stop accepting this failure"}
          </MenuItem>
        )}
        {open && <MenuSeparator />}
        {open && (
          <MenuItem icon="x" onSelect={() => void acts.remove()}>
            Remove
          </MenuItem>
        )}
      </Menu>
    </>
  );
}

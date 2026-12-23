// The user's own uncommitted changes in Land's dialog, before anything runs: the files a merge would
// update that they changed too, and what to do with those (set aside and put back, or a commit with a
// message they can edit); and that the rest stays as it is.
import { TextField } from "../ui/Field.tsx";
import styles from "./Land.module.css";
import { Choice } from "./LandChoice.tsx";
import { type LandMine, type LandPreview, othersLine, ownKind } from "./land.ts";

const SHOWN = 6;

export function OwnChanges({
  own,
  target,
  as,
  onPick,
  message,
  onMessage,
}: {
  own: NonNullable<LandPreview["mine"]>;
  target: string;
  as: LandMine["as"];
  onPick: (as: LandMine["as"]) => void;
  message: string;
  onMessage: (text: string) => void;
}) {
  const others = othersLine(own);
  const n = own.files.length;
  if (n === 0) return others ? <p className={styles.checks}>{others}</p> : null;
  const them = n === 1 ? "it" : "them";
  return (
    <fieldset className={styles.choices}>
      <legend className={styles.label}>Your uncommitted changes</legend>
      <div className={styles.notice} role="status">
        <div className={styles.noticeText}>
          <strong>
            {n === 1
              ? "You changed a file this updates too"
              : `You changed ${n} files this updates too`}
          </strong>
          <span>Choose what happens to your changes in your project folder.</span>
        </div>
        <ul className={styles.own}>
          {own.files.slice(0, SHOWN).map((f) => (
            <li key={f.path}>
              <code>{f.path}</code> <span>{ownKind(f)}</span>
            </li>
          ))}
          {n > SHOWN && <li>and {n - SHOWN} more</li>}
        </ul>
      </div>
      <Choice
        name="land-mine"
        checked={as === "setAside"}
        available
        title="Set them aside, then put them back"
        hint={`Moves ${them} out of the way while ${target} updates, and back right after. If yours no longer fit, they stay safe in a Git stash and you're told.`}
        onPick={() => onPick("setAside")}
      />
      <Choice
        name="land-mine"
        checked={as === "commit"}
        available={own.commit.available}
        title="Commit my changes"
        hint={
          own.commit.available
            ? `Commits ${n === 1 ? "this file" : "these files"} on ${target} first. If the attempt changed the same lines, Land stops and the agent can sort it out.`
            : (own.commit.reason ?? "Not available now")
        }
        onPick={() => onPick("commit")}
      />
      {as === "commit" && own.commit.available && (
        <TextField
          label="Commit message"
          value={message}
          onChange={(e) => onMessage(e.target.value)}
          maxLength={10_000}
        />
      )}
      {others && <p className={styles.checks}>{others}</p>}
    </fieldset>
  );
}

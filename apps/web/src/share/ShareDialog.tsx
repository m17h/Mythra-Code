// Share a thread (screens.md › Share a thread; decisions/0017, F17): what will be saved, what goes in
// it, and Save. The page is made while the dialog is open, so it can say how big it is and what was
// taken out before anything is written. Nothing is uploaded.
import type { EntityOf } from "@mythra/client";
import { selectThread } from "@mythra/client";
import { attemptTitle } from "@mythra/protocol";
import { useState } from "react";
import { useSelector } from "../data/hooks.ts";
import { numberFormat } from "../locale.ts";
import type { Mode } from "../theme/appearance.ts";
import { getAppearance } from "../theme/persist.ts";
import { Button } from "../ui/Button.tsx";
import { Checkbox } from "../ui/Checkbox.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Segmented } from "../ui/Field.tsx";
import { Icon, Spinner } from "../ui/Icon.tsx";
import { closeShare, useShareOpen } from "./open.ts";
import { messageCount } from "./SharedThread.tsx";
import { openPage, revealPage, type Saved, savePage, shellFailure } from "./save.ts";
import styles from "./share.module.css";
import { useSharedPage } from "./useSharedPage.tsx";

const LOOKS: readonly { value: Mode; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const oneDecimal = numberFormat({ maximumFractionDigits: 1 });
const size = (bytes: number) =>
  bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${oneDecimal(bytes / 1_000_000)} MB`;

/** Mounted once, with the thread's toolbar controls. */
export function ShareHost({ threadId }: { threadId: string }) {
  const open = useShareOpen() === threadId;
  const thread = useSelector((s) => selectThread(s, threadId));
  if (!thread) return null;
  return (
    <Dialog
      open={open}
      onClose={closeShare}
      title="Share this thread"
      description="Saves the whole conversation as one web page. Send it to anyone: it opens in any browser, and nothing is uploaded."
    >
      {open && <Body thread={thread} />}
    </Dialog>
  );
}

function Body({ thread }: { thread: EntityOf<"thread"> }) {
  const [work, setWork] = useState(true);
  const [hideHome, setHideHome] = useState(true);
  const [mode, setMode] = useState<Mode>(() => getAppearance().mode);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const title = attemptTitle(thread);
  const { page, error, drawing } = useSharedPage(thread.id, title, { work, mode, hideHome });

  const attempt = async (run: () => Promise<unknown>) => {
    setFailure(null);
    try {
      await run();
    } catch (err) {
      setFailure(shellFailure(err));
    }
  };
  const save = async () => {
    if (!page || saving) return;
    setSaving(true);
    await attempt(async () => {
      const done = await savePage(page.title, page.html);
      if (done) setSaved(done);
    });
    setSaving(false);
  };
  // Another choice makes another page: the saved one isn't it any more.
  const change =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      setSaved(null);
      setFailure(null);
      set(v);
    };

  return (
    <div className={styles.body}>
      <div className={styles.file} aria-live="polite">
        <Icon name="file" className={styles.fileIcon} />
        <span className={styles.name}>{page?.title ?? title}</span>
        <span className={styles.facts}>
          {page ? (
            `${messageCount(page.messages)} · ${size(page.bytes)}`
          ) : error ? null : (
            <>
              <Spinner size={12} />
              Preparing
            </>
          )}
        </span>
      </div>

      <div className={styles.options}>
        <Checkbox
          label="Include work details"
          checked={work}
          disabled={saving}
          onChange={(e) => change(setWork)(e.target.checked)}
        />
        <p className={styles.hint}>Commands, tool calls and file changes, folded like here.</p>
        <Checkbox
          label="Hide your home folder"
          checked={hideHome}
          disabled={saving}
          onChange={(e) => change(setHideHome)(e.target.checked)}
        />
        <p className={styles.hint}>Paths start with ~ instead of your user name.</p>
        <div className={styles.look}>
          <span>Look</span>
          <Segmented
            label="Look"
            options={LOOKS}
            value={mode}
            onChange={change(setMode)}
            disabled={saving}
          />
        </div>
      </div>

      <p className={styles.note}>
        The file holds the whole conversation, for anyone who gets it. Read it over before you send
        it.
      </p>
      {!!page?.secrets && (
        <p className={styles.note} data-strong="">
          <Icon name="check" size={14} />
          <span>
            {page.secrets === 1
              ? "1 thing that looks like a key or password was taken out."
              : `${page.secrets} things that look like keys or passwords were taken out.`}{" "}
            Pictures aren't checked.
          </span>
        </p>
      )}
      {(error || failure) && (
        <p className={styles.error} role="alert">
          {error ? `The page couldn't be made. ${error}` : failure}
        </p>
      )}
      {saved && (
        <p className={styles.note} data-strong="" role="status">
          <Icon name="check" size={14} />
          <span>
            {saved.path ? `Saved to ${saved.path}` : "Saved to your browser's downloads."}
          </span>
        </p>
      )}

      <div className={styles.actions}>
        {saved ? (
          <>
            {saved.path && (
              <>
                <Button onClick={() => void attempt(() => revealPage(saved.path ?? ""))}>
                  Show in folder
                </Button>
                <Button onClick={() => void attempt(() => openPage(saved.path ?? ""))}>Open</Button>
              </>
            )}
            <Button variant="key" onClick={closeShare}>
              Done
            </Button>
          </>
        ) : (
          <>
            <Button data-autofocus="" onClick={closeShare}>
              Cancel
            </Button>
            <Button
              variant="key"
              busy={saving}
              disabled={!page || saving}
              onClick={() => void save()}
            >
              Save…
            </Button>
          </>
        )}
      </div>
      {drawing}
    </div>
  );
}

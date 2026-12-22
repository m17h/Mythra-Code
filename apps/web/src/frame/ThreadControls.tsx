import { selectThread } from "@mythra/client";
import { attemptTitle, type ThreadId } from "@mythra/protocol";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { AgentMenu } from "../agents/AgentMenu.tsx";
import { useCanTryAnother } from "../attempts/data.ts";
import { openTryAnother } from "../attempts/open.ts";
import { TryAnotherHost } from "../attempts/TryAnotherHost.tsx";
import { NO_PROJECT_TOOLS, useIsChat } from "../data/chats.ts";
import { useCanCall, useCommand } from "../data/commands.ts";
import { useSelector, useThreadUnavailable } from "../data/hooks.ts";
import { DoneWhenHost } from "../done-when/DoneWhenHost.tsx";
import { RunControl } from "../drawer/RunControl.tsx";
import { HandoffHost, handoffBlocked } from "../handoff/HandoffHost.tsx";
import { openHandoff } from "../handoff/open.ts";
import { SeesButton } from "../sees/SeesButton.tsx";
import { openShare } from "../share/open.ts";
import { ShareHost } from "../share/ShareDialog.tsx";
import { useCapability } from "../thread-about/data.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { TextField } from "../ui/Field.tsx";
import { Icon } from "../ui/Icon.tsx";
import { matches } from "../ui/keys.ts";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import { useToast } from "../ui/Toast.tsx";
import { bumpThreads } from "./clock.ts";
import { useFrame } from "./state.tsx";
import styles from "./Toolbar.module.css";

/**
 * The view's own toolbar controls (they arrive and leave with the view): the Run control (not on a
 * sub-agent: Run is the thread's app), the terminal and ⋯. The checkout chip and About this thread
 * join them with their own plan items. A thread the engine can't show has none. A chat has no Run
 * or terminal (no project, decisions/0010): a quiet "Chat" says why in its place.
 */
export function ThreadControls({
  projectId,
  threadId,
  drawerOf,
  agent,
}: {
  projectId: string;
  /** The thread on screen (an agent's own id when it's pushed). */
  threadId: string;
  /** Whose drawer the button shows: the drawer belongs to the thread, not to an agent view. */
  drawerOf: string;
  agent: boolean;
}) {
  const frame = useFrame();
  const unavailable = useThreadUnavailable(threadId);
  const chat = useIsChat(projectId);
  const drawer = frame.drawer(drawerOf);
  const shown = drawer.open && drawer.tab.startsWith("term");
  if (unavailable) return null;
  return (
    <div className={styles.right}>
      <SeesButton threadId={threadId} projectId={projectId} />
      {chat && <ChatNote />}
      {!agent && !chat && <RunControl threadId={drawerOf} projectId={projectId} />}
      {!chat && (
        <IconButton
          icon="terminal"
          label="Terminal"
          tip={shown ? "Hide the terminal" : "Terminal"}
          kbd="Ctrl+`"
          pressed={shown}
          onClick={() =>
            shown
              ? frame.toggleDrawer(drawerOf, false)
              : frame.toggleDrawer(drawerOf, true, "terminal")
          }
        />
      )}
      {!agent && (
        <IconButton
          icon="share"
          label="Share"
          tip="Share as a web page"
          aria-haspopup="dialog"
          onClick={() => openShare(threadId)}
        />
      )}
      {agent ? <AgentMenu threadId={threadId} /> : <ThreadMenu threadId={threadId as ThreadId} />}
      {!agent && <HandoffHost threadId={threadId} />}
      {!agent && !chat && <DoneWhenHost threadId={threadId} />}
      {!agent && <TryAnotherHost threadId={threadId} />}
      {!agent && <ShareHost threadId={threadId} />}
    </div>
  );
}

/**
 * Where Run and the terminal would be: what this is, and why they're missing on hover (screen
 * readers hear it with the label). F5 does nothing here; it never reloads the window.
 */
function ChatNote() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && (matches(e, "F5") || matches(e, "Shift+F5"))) e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return (
    <span className={styles.chat} role="note" data-tip={NO_PROJECT_TOOLS}>
      <Icon name="chat" size={14} />
      Chat
      <span className={styles.visuallyHidden}>. {NO_PROJECT_TOOLS}</span>
    </span>
  );
}

function ThreadMenu({ threadId }: { threadId: ThreadId }) {
  const thread = useSelector((s) => selectThread(s, threadId));
  const archive = useCommand("thread.archive");
  const rename = useCommand("thread.update");
  const navigate = useNavigate();
  const toast = useToast();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState("");
  const handoffOn = useCapability("handoff");
  const canHandoff = useCanCall("handoff.start");
  const handoffWhy = thread ? handoffBlocked(thread) : "Loading the thread";
  const another = useCanTryAnother(thread);

  const setArchived = async (archived: boolean) => {
    const done = await archive.run({ threadId, archived });
    if (!done) return;
    bumpThreads();
    if (!archived || !thread) return;
    toast({
      text: `Archived “${attemptTitle(thread)}”`,
      action: { label: "Undo", run: () => void setArchived(false) },
    });
    void navigate({ to: "/new" });
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const next = title.trim();
    if (!next) return;
    if (await rename.run({ threadId, title: next })) {
      setRenaming(false);
      bumpThreads();
    }
  };

  return (
    <>
      <Menu
        label="Thread actions"
        align="end"
        trigger={(p) => <IconButton {...p} icon="more" label="Thread actions" tip="More" />}
      >
        <MenuItem
          icon="pencil"
          disabled={!thread || rename.disabled}
          onSelect={() => {
            setTitle(thread?.title ?? "");
            setRenaming(true);
          }}
        >
          Rename…
        </MenuItem>
        {handoffOn && thread?.lineage.kind !== "child" && (
          <MenuItem
            icon="relay"
            disabled={!!handoffWhy || !canHandoff}
            {...(handoffWhy ? { reason: handoffWhy } : {})}
            onSelect={() => openHandoff(threadId)}
          >
            Hand off…
          </MenuItem>
        )}
        {another.offered && (
          <MenuItem
            icon="fork"
            disabled={another.disabled}
            onSelect={() => openTryAnother(threadId)}
          >
            Try another approach…
          </MenuItem>
        )}
        <MenuItem icon="share" disabled={!thread} onSelect={() => openShare(threadId)}>
          Share…
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon="archive"
          disabled={archive.disabled}
          onSelect={() => void setArchived(true)}
        >
          Archive
        </MenuItem>
      </Menu>
      <Dialog
        open={renaming}
        onClose={() => setRenaming(false)}
        title="Rename thread"
        actions={
          <>
            <Button onClick={() => setRenaming(false)}>Cancel</Button>
            <Button
              variant="key"
              type="submit"
              form="rename-thread"
              busy={rename.pending}
              disabled={rename.disabled || !title.trim()}
            >
              Rename
            </Button>
          </>
        }
      >
        <form id="rename-thread" onSubmit={submit} style={{ marginTop: "var(--sp-16)" }}>
          <TextField
            data-autofocus=""
            label="Title"
            spellCheck
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            error={rename.error}
          />
        </form>
      </Dialog>
    </>
  );
}

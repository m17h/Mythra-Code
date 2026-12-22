// The files an agent mentions, as links that show them in File Explorer or Finder. `FileLinks` goes
// around a reply; the code spans, links and paths in it that read like files (fileRef.ts) ask the
// engine, and become links when it finds them. Without it around, or until then, they stay text.
import type { ThreadId } from "@mythra/protocol";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { useCanCall } from "../../data/commands.ts";
import { useClient } from "../../data/hooks.ts";
import { message } from "../../project/data.ts";
import { useCapability } from "../../thread-about/data.ts";
import { SHOW_IN_FILES } from "../../ui/keys.ts";
import { useToast } from "../../ui/Toast.tsx";
import { codePath } from "./fileRef.ts";
import { type ThreadFiles, threadFiles } from "./files.ts";
import styles from "./markdown.module.css";

interface Scope {
  itemId: string;
  files: ThreadFiles;
  reveal: (path: string) => void;
}

const FilesContext = createContext<Scope | null>(null);

export function FileLinks({
  threadId,
  itemId,
  off,
  children,
}: {
  threadId: string;
  itemId: string;
  /** The reply is still being written, or drawn for a page that leaves this computer. */
  off?: boolean;
  children: ReactNode;
}) {
  const client = useClient();
  const toast = useToast();
  const able = useCapability("fileLinks");
  const on = useCanCall("host.reveal") && able && !off;
  const scope = useMemo<Scope | null>(() => {
    if (!on) return null;
    const reveal = (path: string) =>
      void client
        .call("host.reveal", { threadId: threadId as ThreadId, path })
        .catch((err: unknown) => toast({ text: `Couldn't show the file. ${message(err)}` }));
    return { itemId, files: threadFiles(client, threadId), reveal };
  }, [client, toast, threadId, itemId, on]);
  return <FilesContext value={scope}>{children}</FilesContext>;
}

/** What's inside a link already is never one of its own. */
export function InsideLink({ children }: { children: ReactNode }) {
  return <FilesContext value={null}>{children}</FilesContext>;
}

const never = () => () => {};

/** `children`, as a link to the file at `path` once the engine found it. */
export function FileLink({ path, children }: { path: string | null; children: ReactNode }) {
  const scope = useContext(FilesContext);
  const found = useSyncExternalStore(scope?.files.subscribe ?? never, () =>
    scope && path ? scope.files.get(scope.itemId, path) : null,
  );
  useEffect(() => {
    if (scope && path) scope.files.want(scope.itemId, path);
  }, [scope, path]);
  if (!scope || !found) return children;
  const reveal = () => scope.reveal(found.path);
  return (
    // Not a button: its text is the agent's, to select, copy and quote (feedback/passage.ts). Not an
    // anchor: there's no page to go to.
    // biome-ignore lint/a11y/useSemanticElements: see above
    <span
      role="link"
      tabIndex={0}
      className={styles.file}
      data-tip={found.fullPath}
      aria-description={SHOW_IN_FILES}
      onClick={(e) => {
        // Letting go after selecting part of it, or the second half of a double-click.
        if (e.detail > 1 || !window.getSelection()?.isCollapsed) return;
        reveal();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.repeat) return;
        e.preventDefault();
        reveal();
      }}
    >
      <InsideLink>{children}</InsideLink>
    </span>
  );
}

export function CodeSpan({ text }: { text: string }) {
  return (
    <FileLink path={codePath(text)}>
      <code>{text}</code>
    </FileLink>
  );
}

// "Open in your browser?": what a link in an agent's page comes to (visuals/links.ts). A page can't go
// anywhere itself; it asks, and only a click or key the user just made in that page is heard. The
// question shows the whole address with its site set apart, then the engine opens it in the default
// browser, or shows a file of this thread's in its folder. The frame and the app never navigate.
import type { ThreadId } from "@mythra/protocol";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useCanCall } from "../../data/commands.ts";
import { useClient } from "../../data/hooks.ts";
import { message } from "../../project/data.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { SHOW_IN_FILES } from "../../ui/keys.ts";
import { useToast } from "../../ui/Toast.tsx";
import { LinkGate, readPageLink } from "../../visuals/index.ts";
import styles from "./links.module.css";

/** A page's request to open a link; heard only while the user is using that page. */
export type AskLink = (page: string, url: string, frame: HTMLIFrameElement) => void;

const gate = new LinkGate();

/** The user just clicked or pressed a key, and it was in this frame. A script alone can't fake it. */
export function usedByHand(frame: HTMLIFrameElement): boolean {
  return document.activeElement === frame && navigator.userActivation?.isActive !== false;
}

type Asked = { page: string } & (
  | { kind: "web"; url: string; host: string }
  | { kind: "file"; path: string; fullPath: string }
);

export function usePageLinks(threadId: string): { ask: AskLink; dialog: ReactNode } {
  const client = useClient();
  const toast = useToast();
  const canOpen = useCanCall("host.openUrl");
  const [asked, setAsked] = useState<Asked | null>(null);
  // What it said, while the dialog fades out.
  const [shown, setShown] = useState<Asked | null>(null);
  const open = useRef<string>(undefined);

  // Leaving the thread is a no.
  useEffect(
    () => () => {
      if (open.current !== undefined) gate.answered(open.current, false);
      open.current = undefined;
    },
    [],
  );

  const show = (a: Asked) => {
    setAsked(a);
    setShown(a);
  };
  const answer = (yes: boolean) => {
    if (open.current === undefined) return;
    gate.answered(open.current, yes);
    open.current = undefined;
    setAsked(null);
  };

  const ask: AskLink = (page, url, frame) => {
    if (!canOpen || !usedByHand(frame) || !gate.ask(page)) return;
    open.current = page;
    const link = readPageLink(url);
    if (!link) {
      answer(false);
      toast({ text: "Mythra only opens web links and this thread's files." });
      return;
    }
    if (link.kind === "web") return show({ page, ...link });
    client.call("files.locate", { threadId: threadId as ThreadId, paths: [link.path] }).then(
      ({ files }) => {
        if (open.current !== page) return;
        const found = files[0];
        if (found) return show({ page, kind: "file", path: link.path, fullPath: found.fullPath });
        answer(false);
        toast({ text: "That file isn't in this thread's folder." });
      },
      (err: unknown) => {
        answer(false);
        toast({ text: `Couldn't look for the file. ${message(err)}` });
      },
    );
  };

  const go = () => {
    if (!asked) return;
    answer(true);
    const sent =
      asked.kind === "web"
        ? client.call("host.openUrl", { url: asked.url })
        : client.call("host.reveal", { threadId: threadId as ThreadId, path: asked.path });
    sent.catch((err: unknown) => toast({ text: `Couldn't open it. ${message(err)}` }));
  };

  const web = shown?.kind === "web" ? shown : undefined;
  const dialog = (
    <Dialog
      open={asked !== null}
      onClose={() => answer(false)}
      title={web ? "Open in your browser?" : `${SHOW_IN_FILES}?`}
      description={
        shown && (
          <>
            <span className={styles.from}>A page the agent made links to:</span>
            <span className={styles.address}>
              {shown.kind === "web" ? (
                <Address url={shown.url} host={shown.host} />
              ) : (
                shown.fullPath
              )}
            </span>
          </>
        )
      }
      actions={
        <>
          <Button data-autofocus onClick={() => answer(false)}>
            Cancel
          </Button>
          <Button variant="key" onClick={go}>
            {web ? "Open link" : "Show file"}
          </Button>
        </>
      }
    />
  );
  return { ask, dialog };
}

function Address({ url, host }: { url: string; host: string }) {
  const at = url.indexOf("//") + 2; // links.ts takes no name or password before the host
  return (
    <>
      {url.slice(0, at)}
      <b>{host}</b>
      {url.slice(at + host.length)}
    </>
  );
}

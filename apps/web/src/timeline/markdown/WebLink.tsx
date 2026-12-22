// A web link in what an agent or the user wrote. It opens in the user's browser through the engine
// (`host.openUrl`), never in the app's own window. A real address in `href` makes the right-click
// menu offer Copy link (PLATFORM-045).
import { type MouseEvent, type ReactNode, useCallback, useContext, useState } from "react";
import { useClient } from "../../data/hooks.ts";
import { message } from "../../project/data.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { useToast } from "../../ui/Toast.tsx";
import { TimelineContext } from "../context.ts";
import { InsideLink } from "./FileLinks.tsx";
import styles from "./markdown.module.css";
import { bareUrl, leadsElsewhere, realUrl } from "./webLink.ts";

export type OpenUrl = (url: string) => void;

/** Opens an http(s) address in the user's browser. */
export function useOpenUrl(): OpenUrl {
  const client = useClient();
  const toast = useToast();
  return useCallback(
    (url) =>
      void client
        .call("host.openUrl", { url })
        .catch((err: unknown) => toast({ text: `Couldn't open the link. ${message(err)}` })),
    [client, toast],
  );
}

export function WebLink({
  url,
  label,
  openUrl,
  children,
}: {
  url: string;
  /** The link's words as they were written: what it says it leads to. */
  label: string;
  openUrl: OpenUrl;
  children: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const saved = !!useContext(TimelineContext)?.stills;
  const real = realUrl(url);
  const tip = label === url ? undefined : real;
  const go = (e: MouseEvent) => {
    e.preventDefault();
    // Letting go after selecting part of it, or the second half of a double-click.
    if (e.detail > 1 || (e.detail === 1 && window.getSelection()?.isCollapsed === false)) return;
    if (leadsElsewhere(label, url)) setAsking(true);
    else openUrl(url);
  };
  return (
    <>
      <a
        href={url}
        className={styles.web}
        rel="noreferrer noopener"
        // A saved page has no scripts, so no tooltip layer.
        {...(saved ? { title: real } : { "data-tip": tip })}
        onClick={go}
        // The middle button would open a window of the app's.
        onAuxClick={(e) => e.button === 1 && go(e)}
      >
        <InsideLink>{children}</InsideLink>
      </a>
      {asking && (
        <Dialog
          open
          onClose={() => setAsking(false)}
          alert
          title="This link goes somewhere else"
          description="Its text names a different site from the one it opens:"
          actions={
            <>
              <Button data-autofocus="" onClick={() => setAsking(false)}>
                Cancel
              </Button>
              <Button
                variant="key"
                onClick={() => {
                  setAsking(false);
                  openUrl(url);
                }}
              >
                Open {new URL(url).host}
              </Button>
            </>
          }
        >
          <p className={styles.address}>{real}</p>
        </Dialog>
      )}
    </>
  );
}

/** Plain text (the user's own message, a report) with its web addresses as links. */
export function LinkedText({ text, openUrl }: { text: string; openUrl: OpenUrl }) {
  const out: ReactNode[] = [];
  let from = 0;
  for (const m of text.matchAll(/https?:\/\/|localhost:|127\.0\.0\.1:|0\.0\.0\.0:|\[::1?\]:/gi)) {
    if (m.index < from) continue;
    const found = bareUrl(text.slice(m.index), text[m.index - 1] ?? "");
    if (!found) continue;
    out.push(
      text.slice(from, m.index),
      <WebLink key={m.index} url={found.url} label={found.text} openUrl={openUrl}>
        {found.text}
      </WebLink>,
    );
    from = m.index + found.text.length;
  }
  out.push(text.slice(from));
  return out;
}

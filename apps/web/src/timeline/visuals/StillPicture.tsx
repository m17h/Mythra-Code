// A visual in a shared page (share/): the picture taken of it, or its page without scripts. It keeps
// the mode it was drawn in, whatever the page around it does (printing turns the page light).
import type { Still } from "../context.ts";
import styles from "./visuals.module.css";

export function StillPicture({ still, title }: { still: Still; title: string }) {
  if ("error" in still) return null;
  return (
    <div className={styles.media} data-scope={still.mode}>
      {"src" in still ? (
        <img
          className={styles.still}
          src={still.src}
          alt={title}
          width={still.width}
          height={still.height}
        />
      ) : (
        // Its document goes in as srcdoc when the page is made (share/page.ts), not in the app.
        <iframe
          className={styles.iframe}
          title={title}
          sandbox=""
          style={{ height: still.height }}
          data-doc={still.doc}
        />
      )}
    </div>
  );
}

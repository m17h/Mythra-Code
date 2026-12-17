import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Trash2, TriangleAlert } from "lucide-react";
import { settleConfirm, useConfirmStore, type ConfirmRequest } from "../lib/confirmDialog";
import { Button, Dialog } from "./ui";

/**
 * Mythra Code's own confirmation dialog, replacing the OS-native window that
 * Tauri's confirm() shows (05 P12). Messages follow the app-wide convention of
 * "Question?\n\nConsequences." — the first paragraph becomes the heading.
 *
 * Small and centred. A plain confirmation has no icon and a primary button.
 * `tone: "danger"` (the caller decides; nothing is guessed from the wording)
 * adds a red icon tile, a solid red confirm and `role="alertdialog"`. Cancel
 * always takes focus first, so Enter never confirms until the person moves
 * to the confirm button.
 */
export function ConfirmDialogModal() {
  const request = useConfirmStore((state) => state.queue[0] ?? null);
  return request ? <ConfirmDialogContents key={request.id} request={request} /> : null;
}

/**
 * A bare "Confirm" says nothing about what happens. When a caller left the
 * default, name the action from the question instead ("Delete", "Archive").
 */
const ACTION_VERBS = ["delete", "undo", "remove", "archive", "discard", "revert", "restore", "reset", "replace", "overwrite", "stop", "cancel", "close", "leave", "merge", "push", "apply", "install", "restart", "sign out", "disconnect", "revoke", "clear"];
function actionLabel(label: string, title: string): string {
  if (label !== "Confirm") return label;
  const lower = title.toLowerCase();
  const verb = ACTION_VERBS.find((candidate) => new RegExp(`(^|\\s)${candidate}\\b`).test(lower));
  return verb ? verb.charAt(0).toUpperCase() + verb.slice(1) : label;
}

/** Deleting things gets the bin; every other danger gets the warning sign. */
const DELETE_WORDS = /\b(delete|discard|remove)\b/i;

function ConfirmDialogContents({ request }: { request: ConfirmRequest }) {
  const [linkError, setLinkError] = useState("");
  const cancel = () => settleConfirm(request.id, false);

  const [title, ...body] = request.message.split("\n\n");
  const danger = request.tone === "danger";
  const confirmLabel = actionLabel(request.confirmLabel, title);
  const bodyText = body.join("\n\n");
  return (
    <Dialog
      onClose={cancel}
      size="sm"
      placement="center"
      role={danger ? "alertdialog" : "dialog"}
      tone={danger ? "danger" : "default"}
      icon={danger ? (DELETE_WORDS.test(confirmLabel) ? Trash2 : TriangleAlert) : undefined}
      title={title}
      description={bodyText || undefined}
      className={`confirm-dialog-sheet${request.footer ? " confirm-dialog-detailed" : ""}`}
      footer={<>
        <Button variant="secondary" data-autofocus onClick={cancel}>{request.cancelLabel}</Button>
        <Button
          variant={danger ? "danger-solid" : "primary"}
          className={danger ? "confirm-danger" : undefined}
          onClick={() => settleConfirm(request.id, true)}
        >
          {confirmLabel}
        </Button>
      </>}
    >
      {request.links?.length || linkError || request.footer ? <>
        {request.links?.length ? <nav className="confirm-dialog-links" aria-label="Related links">
          {request.links.map((link) => <a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer" onClick={(event) => {
            if (!("__TAURI_INTERNALS__" in window)) return;
            event.preventDefault();
            void openUrl(link.url).catch(() => setLinkError("Could not open the link in your browser. Please try again."));
          }}>{link.label} ↗</a>)}
        </nav> : null}
        {linkError && <p className="confirm-dialog-footnote" role="status">{linkError}</p>}
        {request.footer && <p className="confirm-dialog-footnote">{request.footer}</p>}
      </> : null}
    </Dialog>
  );
}

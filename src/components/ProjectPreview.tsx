import { useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Camera, ExternalLink, Monitor, RefreshCw, Smartphone, X } from "lucide-react";
import { PixelWorkingMark } from "./PixelWorkingMark";
import { useModalFocus } from "../hooks/useModalFocus";
import { friendlyError } from "../lib/errors";
import { localAddress, suggestedOrigin } from "../lib/projectPreview";
import "./ProjectPreview.css";

type Point = { x: number; y: number };
type Capture = {
  png: string;
  console: string[];
  url: string;
  narrow: boolean;
};

function markedScreenshot(image: HTMLImageElement, pin: Point) {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not mark this screenshot.");
  ctx.drawImage(image, 0, 0);
  ctx.beginPath();
  ctx.arc(pin.x * canvas.width, pin.y * canvas.height, 16, 0, Math.PI * 2);
  ctx.lineWidth = 7;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#e11d48";
  ctx.stroke();
  const data = canvas.toDataURL("image/png");
  if (!data.startsWith("data:image/png;base64,")) throw new Error("Could not save this screenshot.");
  return data.split(",")[1];
}

const clamp = (n: number) => Math.min(1, Math.max(0, n));

export default function ProjectPreview({ projectName, readTerminal, onStage, onClose }: {
  projectName: string;
  readTerminal: () => string;
  onStage: (path: string, note: string) => boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const title = useId();
  const [address, setAddress] = useState(() => suggestedOrigin(readTerminal()));
  const [narrow, setNarrow] = useState(false);
  const [latest, setLatest] = useState<Capture | null>(null);
  const [previous, setPrevious] = useState<Capture | null>(null);
  const [showPrevious, setShowPrevious] = useState(false);
  const [pin, setPin] = useState<Point | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"capture" | "save" | null>(null);
  const [error, setError] = useState("");
  const url = localAddress(address);
  const selected = showPrevious ? previous : latest;
  const visible = selected && selected.url === url && selected.narrow === narrow ? selected : null;
  const close = () => { if (busy !== "save") onClose(); };
  useModalFocus(dialog, true, { onEscape: close });

  const resetTarget = () => {
    setShowPrevious(false);
    setPin(null);
    setError("");
  };
  const capture = async () => {
    if (!url || busy) return;
    setError("");
    setBusy("capture");
    try {
      const result = await invoke<Pick<Capture, "png" | "console">>("capture_project_preview", { url, narrow });
      if (!dialog.current?.isConnected) return;
      setPrevious(latest?.url === url && latest.narrow === narrow ? latest : null);
      setLatest({ ...result, url, narrow });
      resetTarget();
    } catch (reason) {
      setError(friendlyError(reason) + (visible ? " The earlier snapshot is still shown." : ""));
    } finally { setBusy(null); }
  };

  const stage = async () => {
    const source = image.current;
    if (!visible || busy || !source?.complete || !source.naturalWidth) return;
    setBusy("save");
    setError("");
    try {
      const path = await invoke<string>("save_pasted_image", {
        dataBase64: pin ? markedScreenshot(source, pin) : visible.png,
        extension: "png", displayName: "Project preview.png",
      });
      if (!dialog.current?.isConnected) return;
      const size = source.naturalWidth + " × " + source.naturalHeight;
      const location = pin ? " The red circle marks the area I mean." : "";
      const caption = "Local site preview (" + size + ")." + location;
      if (!onStage(path, [caption, note.trim()].filter(Boolean).join("\n"))) {
        setError("The conversation changed or is busy. Open the intended draft and try again.");
      }
    } catch (reason) {
      setError(friendlyError(reason));
    } finally { setBusy(null); }
  };

  return <div className="modal-backdrop project-preview-backdrop">
    <div className="project-preview" role="dialog" aria-modal="true" aria-labelledby={title} ref={dialog}>
      <header>
        <h2 id={title}>Site preview</h2><span>{projectName}</span>
        <button type="button" className="icon-button" aria-label="Close preview" disabled={busy === "save"} onClick={close}><X size={16} /></button>
      </header>
      <form onSubmit={(event) => { event.preventDefault(); void capture(); }}>
        <input data-autofocus aria-label="Local site address" type="url" value={address} placeholder="http://localhost:5173"
          spellCheck={false} autoComplete="off" maxLength={2048} readOnly={Boolean(busy)}
          onChange={(event) => { setAddress(event.target.value); resetTarget(); }} />
        <div role="group" aria-label="Window size" className="project-preview-switch">
          <button type="button" aria-pressed={!narrow} disabled={Boolean(busy)} title="Wide browser window" aria-label="Wide"
            onClick={() => { setNarrow(false); resetTarget(); }}><Monitor size={16} /></button>
          <button type="button" aria-pressed={narrow} disabled={Boolean(busy)} title="Narrow browser window" aria-label="Narrow"
            onClick={() => { setNarrow(true); resetTarget(); }}><Smartphone size={16} /></button>
        </div>
        <button className="primary-button" type="submit" disabled={!url || Boolean(busy)}>
          {busy === "capture" ? <PixelWorkingMark size="md" /> : visible ? <RefreshCw size={14} /> : <Camera size={14} />}
          {busy === "capture" ? "Loading…" : visible ? "Refresh" : "Capture"}
        </button>
        <button className="secondary-button" type="button" disabled={!url || Boolean(busy)} title="Open in your regular browser"
          aria-label="Open in your regular browser" onClick={() => {
            if (url) void openUrl(url).catch((reason) => setError(friendlyError(reason)));
          }}><ExternalLink size={14} /></button>
      </form>
      {error && <p role="alert">{error}</p>}
      {!visible ? <div className="project-preview-empty">
        <Monitor size={28} aria-hidden="true" />
        <strong>Capture a running site</strong>
        <p>Start your server with Run or in a terminal. Use localhost, 127.0.0.1 or [::1] with a port above 1023. A page path is optional. Leave out credentials, queries and fragments.</p>
        <p>Check the suggested address first. Capture opens the site in a fresh Chrome, Edge or Chromium profile. The page can run scripts and make network requests.</p>
      </div> : <>
        <div className="project-preview-caption">
          <span>Click to mark a spot, or focus the image and use arrow keys.</span>
          {pin && <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => setPin(null)}>Clear mark</button>}
          {previous && <div role="group" aria-label="Compare snapshots" className="project-preview-switch">
            {[true, false].map((older) => <button type="button" key={String(older)} aria-pressed={older === showPrevious} disabled={Boolean(busy)}
              onClick={() => { setPin(null); setShowPrevious(older); }}>{older ? "Previous" : "Latest"}</button>)}
          </div>}
        </div>
        <div className="project-preview-stage">
          <button type="button" className="project-preview-target" disabled={Boolean(busy)}
            aria-label={pin ? "Mark at " + Math.round(pin.x * 100) + "% across and " + Math.round(pin.y * 100) + "% down" : "Mark a spot in the snapshot"}
            onClick={(event) => {
              const bounds = event.currentTarget.getBoundingClientRect();
              setPin(event.detail === 0 ? pin ?? { x: .5, y: .5 } : {
                x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height),
              });
            }}
            onKeyDown={(event) => {
              if (!["ArrowUp", "ArrowDown", "ArrowRight", "ArrowLeft"].includes(event.key)) return;
              event.preventDefault();
              const step = event.shiftKey ? .1 : .01;
              const x = pin?.x ?? .5;
              const y = pin?.y ?? .5;
              setPin({ x: clamp(x + (event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0)),
                y: clamp(y + (event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0)) });
            }}>
            <img ref={image} alt="Captured local site" src={"data:image/png;base64," + visible.png} draggable={false}
              onError={() => setError("The captured image could not be displayed.")} />
            {pin && <span aria-hidden="true" style={{ left: pin.x * 100 + "%", top: pin.y * 100 + "%" }} />}
          </button>
        </div>
        {visible.console.length > 0 && <details>
          <summary>Browser console ({visible.console.length}) · Excluded from draft</summary>
          <pre>{visible.console.join("\n")}</pre>
        </details>}
        <footer>
          <textarea aria-label="Preview feedback" placeholder="What should change here?" rows={2} maxLength={4000} value={note}
            onChange={(event) => setNote(event.target.value)} disabled={busy === "save"} />
          <button className="primary-button" type="button" disabled={Boolean(busy)} onClick={() => void stage()}>
            {busy === "save" && <PixelWorkingMark size="md" />} Add to draft
          </button>
        </footer>
        <small>Review the image for private information. The snapshot and note stay in your draft until you send it.</small>
      </>}
    </div>
  </div>;
}

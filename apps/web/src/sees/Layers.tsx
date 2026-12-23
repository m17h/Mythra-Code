// One row per layer the session got: where it came from, who loads it, its size, and the "changes
// apply on the next run" note when its source changed since the session started. Text the engine
// sent opens in place; a file the provider reads itself is named by its path.
import type { AgentContextLayer, AgentContextMcpServer } from "@mythra/protocol";
import { type ReactNode, useId, useState } from "react";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { bytes, changeNote, layerScope, layerTitle, loadLine, shortPath } from "./labels.ts";
import styles from "./Sees.module.css";

export function Section({
  title,
  meta,
  children,
}: {
  title: string;
  meta?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={styles.sec} aria-labelledby={id}>
      <h3 id={id} className={styles.secHead}>
        <span>{title}</span>
        {meta && <span className={styles.meta}>{meta}</span>}
      </h3>
      {children}
    </section>
  );
}

export function ChangeNote({ text }: { text: string | null }) {
  if (!text) return null;
  return <p className={styles.change}>{text}</p>;
}

export function LayerRow({
  layer,
  provider,
  action,
}: {
  layer: AgentContextLayer;
  provider: string;
  action?: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  const textId = useId();
  const file = layer.source.type === "file" ? layer.source.path : null;
  return (
    <div className={styles.row} data-change={layer.change}>
      <span className={styles.rowIcon}>
        {file ? <Icon name="book-closed" size={14} /> : <Icon name="sparkle" size={14} />}
      </span>
      <div className={styles.rowMain}>
        <div className={styles.rowTitle}>
          <span className={file ? styles.mono : undefined}>{layerTitle(layer)}</span>
          <span className={styles.scope}>{layerScope(layer)}</span>
        </div>
        <div className={styles.rowDetail}>
          {file && (
            <span className={styles.path} title={file}>
              {shortPath(file)}
            </span>
          )}
          <span>
            {loadLine(layer.origin, provider)} · {bytes(layer.bytes)}
            {layer.truncated ? " · cut to the 128 KB cap" : ""}
          </span>
        </div>
        <ChangeNote text={changeNote(layer.change)} />
        {shown && layer.text !== undefined && (
          <pre id={textId} className={styles.text}>
            {layer.text}
          </pre>
        )}
      </div>
      <div className={styles.rowActs}>
        {action}
        {layer.text !== undefined && (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={shown}
            aria-controls={shown ? textId : undefined}
            onClick={() => setShown(!shown)}
          >
            {shown ? "Hide text" : "Show text"}
          </Button>
        )}
      </div>
    </div>
  );
}

export function McpRow({
  server,
  provider,
  isolated,
}: {
  server: AgentContextMcpServer;
  provider: string;
  isolated: boolean;
}) {
  return (
    <div className={styles.row} data-change={server.change}>
      <span className={styles.rowIcon}>
        <Icon name="sparkle" size={14} />
      </span>
      <div className={styles.rowMain}>
        <div className={styles.rowTitle}>
          <span className={styles.mono}>{server.name}</span>
          <span className={styles.scope}>Mythra's tools</span>
        </div>
        <div className={styles.rowDetail}>
          <span className={styles.path}>{server.url}</span>
          {server.alwaysLoad.length > 0 && (
            <span>Loads {server.alwaysLoad.join(", ")} up front; the rest on demand</span>
          )}
        </div>
        <ChangeNote text={changeNote(server.change)} />
        {!isolated && (
          <p className={styles.note}>
            {provider} also starts the MCP servers in your own setup; Mythra doesn't list those.
          </p>
        )}
      </div>
    </div>
  );
}

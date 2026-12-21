// A check run's output, one click away: its button and, once pressed, the text under the row.
import type { EntityOf } from "@mythra/client";
import { type ReactNode, useState } from "react";
import { useClient } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./Receipt.module.css";

const TAIL = 64 * 1024;

export function useOutput(run: EntityOf<"checkRun">): { button: ReactNode; panel: ReactNode } {
  const client = useClient();
  const [output, setOutput] = useState<{ text: string; more: boolean } | "loading" | string>();
  const shown = output !== undefined;
  const toggle = async () => {
    if (shown) return setOutput(undefined);
    setOutput("loading");
    try {
      const r = await client.call("output.read", {
        outputId: run.outputId,
        offset: 0,
        length: TAIL,
      });
      setOutput({ text: r.data, more: !r.eof });
    } catch (err) {
      setOutput(`Couldn't read the output: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const button = (
    <Button size="sm" variant="ghost" aria-expanded={shown} onClick={() => void toggle()}>
      {shown ? "Hide output" : "Output"}
    </Button>
  );
  let panel: ReactNode = null;
  if (output === "loading") panel = <p className={styles.quiet}>Reading the output…</p>;
  else if (typeof output === "string") panel = <p className={styles.error}>{output}</p>;
  else if (output) {
    panel = (
      <pre className={styles.output}>
        {output.text || "No output."}
        {(output.more || run.outputTruncated) && "\n… the rest is cut"}
      </pre>
    );
  }
  return { button, panel };
}

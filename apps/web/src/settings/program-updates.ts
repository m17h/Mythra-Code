// The `updates` topic for Settings › Updates, and what a program's row says. Opening the page makes
// the engine look at the programs; every state here is one the engine reported.
import { type CallArgs, type EntityOf, selectProgramUpdates } from "@mythra/client";
import { useEffect, useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { useCapability } from "../thread-about/data.ts";
import { callFailure } from "./data.ts";

export type Program = EntityOf<"programUpdates">["programs"][number];

export function useProgramUpdates() {
  const client = useClient();
  const served = useCapability("programUpdates");
  const allowed = useCanCall("updates.check");
  useEffect(() => (served ? client.subscribe("updates").unsubscribe : undefined), [client, served]);
  const updates = useSelector(selectProgramUpdates);
  const [error, setError] = useState<string>();
  function check() {
    if (!served || !allowed) return;
    setError(undefined);
    client.call("updates.check", {} as CallArgs<"updates.check">).catch((err) => {
      setError(callFailure(err));
    });
  }
  return {
    served,
    allowed,
    checking: updates?.checking ?? false,
    list: updates?.programs ?? [],
    error,
    check,
  };
}

export interface ProgramState {
  tone: "ok" | "todo" | "bad";
  word: string;
  detail: string;
}

/** The last line an update printed, without its arrow: the closest it comes to saying how far it is. */
function lastLine(log: string): string {
  return (log.trimEnd().split("\n").at(-1) ?? "").replace(/^=+>\s*/, "").trim();
}

export function programState(p: Program, checking: boolean): ProgramState {
  const { run, installed, latest } = p;
  // "0.179.0 · npm": how it was installed is part of what's there now.
  const how = p.method ? ` · ${p.method.replace(/^(Its|The) /, (w) => w.toLowerCase())}` : "";
  if (run?.state === "running") {
    const said = lastLine(run.log);
    const detail = `${run.from} to ${latest}${said ? ` · ${said}` : ""}`;
    return { tone: "todo", word: "Updating…", detail };
  }
  if (run?.state === "failed" && (p.newer || !installed)) {
    return {
      tone: "bad",
      word: "Update failed",
      detail: installed ? `${installed} is still installed` : "It no longer starts",
    };
  }
  if (!installed) {
    return checking
      ? { tone: "todo", word: "Checking…", detail: "" }
      : { tone: "todo", word: "Not installed", detail: "" };
  }
  if (p.newer) {
    return {
      tone: "todo",
      word: "Update available",
      detail: `${latest}, you have ${installed}${how}`,
    };
  }
  if (!latest) {
    return checking
      ? { tone: "todo", word: "Checking…", detail: installed + how }
      : { tone: "todo", word: "Not checked", detail: installed + how };
  }
  const word = run?.state === "succeeded" && run.to === installed ? "Updated" : "Up to date";
  return { tone: "ok", word, detail: installed + how };
}

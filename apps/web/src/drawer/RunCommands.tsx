import { CallError } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { TextField } from "../ui/Field.tsx";
import { Spinner } from "../ui/Icon.tsx";
import { useRun, useRunConfig } from "./data.ts";
import styles from "./RunCommands.module.css";

/**
 * The project's Run and "Before each run" commands (PLAN.md M2.13). Saving is the approval: nothing
 * runs until Run is pressed. With no Run command yet, the engine's "Find run command" starts at
 * once with the thread's own model; its suggestion only fills the fields, it never saves or runs.
 */
export function RunCommands({
  open,
  onClose,
  threadId,
  projectId,
}: {
  open: boolean;
  onClose: () => void;
  threadId: string;
  projectId: string;
}) {
  const client = useClient();
  const { config, find, project } = useRunConfig(projectId);
  const { thread } = useRun(threadId);
  const save = useCommand("runConfig.set");
  const [run, setRun] = useState("");
  const [before, setBefore] = useState("");
  const [findError, setFindError] = useState<string | null>(null);
  const asked = useRef(false);

  const binding = thread?.binding;
  const finding = find?.status === "finding";
  const mine = find && find.status !== "dismissed" ? find : undefined;

  const startFind = async () => {
    if (!binding || binding.provider === "unknown") return;
    setFindError(null);
    try {
      await client.call("runConfig.find", {
        projectId: projectId as ProjectId,
        provider: binding.provider,
        model: binding.model,
      });
    } catch (err) {
      setFindError(err instanceof CallError ? err.message : String(err));
    }
  };

  // Each time it opens: the saved commands in the fields, and Find when there's nothing to show.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on opening
  useEffect(() => {
    if (!open) {
      asked.current = false;
      return;
    }
    setRun(config?.run ?? "");
    setBefore(config?.beforeEachRun ?? "");
    setFindError(null);
    if (!config?.run && !asked.current && !finding && find?.status !== "suggested") {
      asked.current = true;
      void startFind();
    }
  }, [open]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await save.run({
      projectId: projectId as ProjectId,
      run: run.trim() || null,
      beforeEachRun: before.trim() || null,
      ...(config?.cwd ? { cwd: config.cwd } : {}),
    });
    if (r) onClose();
  };

  const takeSuggestion = () => {
    const s = mine?.suggestion;
    if (!s) return;
    setRun(s.run);
    setBefore(s.beforeEachRun ?? "");
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Run commands"
      description={`What Run starts for ${project?.name ?? "this project"}, in the thread's checkout.`}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="key"
            type="submit"
            form="run-commands"
            busy={save.pending}
            disabled={save.disabled}
          >
            Save
          </Button>
        </>
      }
    >
      <form id="run-commands" className={styles.form} onSubmit={submit}>
        <TextField
          data-autofocus=""
          label="Run"
          placeholder="pnpm dev"
          spellCheck={false}
          autoComplete="off"
          value={run}
          onChange={(e) => setRun(e.target.value)}
          error={save.error}
        />
        <TextField
          label="Before each run"
          placeholder="pnpm install"
          hint="Optional. Runs first, every time; if it fails, Run doesn't start."
          spellCheck={false}
          autoComplete="off"
          value={before}
          onChange={(e) => setBefore(e.target.value)}
        />
        <div className={styles.find} aria-live="polite">
          {finding ? (
            <p className={styles.status}>
              <Spinner size={12} />
              Looking at the project's manifests for a Run command…
            </p>
          ) : mine?.status === "suggested" && mine.suggestion ? (
            <div className={styles.suggestion}>
              <div className={styles.suggested}>
                <span className={styles.label}>Suggested</span>
                <code>{mine.suggestion.run}</code>
                {mine.suggestion.beforeEachRun && (
                  <span className={styles.label}>
                    after <code>{mine.suggestion.beforeEachRun}</code>
                  </span>
                )}
              </div>
              <p className={styles.reason}>{mine.suggestion.reason}</p>
              <div className={styles.row}>
                <Button size="sm" onClick={takeSuggestion}>
                  Use this
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void client
                      .call("runConfig.dismissSuggestion", { runFindId: mine.id })
                      .catch(() => {})
                  }
                >
                  Dismiss
                </Button>
              </div>
            </div>
          ) : (
            <div className={styles.row}>
              <Button
                size="sm"
                variant="ghost"
                icon="search"
                disabled={!binding}
                onClick={() => void startFind()}
              >
                Find run command
              </Button>
              {(findError || mine?.status === "failed") && (
                <span className={styles.error}>{findError ?? mine?.error ?? "Find failed"}</span>
              )}
            </div>
          )}
        </div>
        {project && !project.trusted && (
          <p className={styles.note}>Run only runs in trusted projects. Trust this one first.</p>
        )}
      </form>
    </Dialog>
  );
}

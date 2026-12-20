// Checks & Run for a project (M3.16): the Run command (with the engine's Find run command), the
// checks that prove a thread is done, and how new worktrees are prepared. One Run control lives
// in the thread's toolbar (rule 2); this page only sets what it runs.
import type { CheckDraft, CheckId, ProjectId, ProviderId } from "@mythra/protocol";
import { useMemo } from "react";
import { useModels } from "../composer/useModels.ts";
import { useCommand } from "../data/commands.ts";
import { Button } from "../ui/Button.tsx";
import { Spinner } from "../ui/Icon.tsx";
import { EditableCommand } from "./Commands.tsx";
import { useAgentConfig, useEngineQuery, useProjectTopic, useReadyProviders } from "./data.ts";
import { PIcon } from "./icons.tsx";
import { Calm, Group, Problem, parts, Row, Rows, SectionHead, Switch } from "./parts.tsx";
import { TrustAsk } from "./Trust.tsx";

/** Which model Find run command asks: the project's Threads model, else a ready provider's default. */
export function useFinder(projectId: ProjectId) {
  const config = useAgentConfig(projectId);
  const providers = useReadyProviders();
  const models = useModels(providers.map((p) => p.id));
  return useMemo(() => {
    const main = config.data?.resolved.effective.roles.main;
    if (main?.provider && main.model && providers.some((p) => p.id === main.provider))
      return { provider: main.provider as ProviderId, model: String(main.model) };
    for (const p of providers) {
      const list = models.get(p.id) ?? [];
      const m = list.find((x) => x.default) ?? list[0];
      if (m) return { provider: p.id as ProviderId, model: m.id };
    }
    return undefined;
  }, [config.data, providers, models]);
}

export function RunGroup({ projectId }: { projectId: ProjectId }) {
  const { project, runConfig, runFind } = useProjectTopic(projectId);
  const set = useCommand("runConfig.set");
  const find = useCommand("runConfig.find");
  const dismiss = useCommand("runConfig.dismissSuggestion");
  const finder = useFinder(projectId);
  const found = runFind?.status === "suggested" ? runFind.suggestion : undefined;
  // A suggestion that is already the Run command (it was used) has nothing left to offer.
  const suggestion =
    found &&
    (found.run !== runConfig?.run ||
      (found.beforeEachRun ?? null) !== (runConfig?.beforeEachRun ?? null))
      ? found
      : undefined;
  const save = async (v: Record<string, string | null>) =>
    Boolean(
      await set.run({
        projectId,
        run: v.run ?? null,
        beforeEachRun: v.beforeEachRun ?? null,
        ...(v.cwd ? { cwd: v.cwd } : {}),
      }),
    );
  return (
    <Group title="Run">
      <Rows>
        <EditableCommand
          title={
            <>
              Run <span className={parts.tag}>F5</span>
            </>
          }
          empty="Not set yet. It starts your app from a thread's toolbar."
          disabled={!project || set.disabled}
          fields={[
            { key: "run", label: "Run", value: runConfig?.run, placeholder: "pnpm dev" },
            {
              key: "beforeEachRun",
              label: "Before each run",
              value: runConfig?.beforeEachRun,
              placeholder: "pnpm install",
              hint: "Optional. Runs first, every time.",
            },
            {
              key: "cwd",
              label: "In folder",
              value: runConfig?.cwd,
              placeholder: "apps/web",
              hint: "Optional, inside the checkout.",
            },
          ]}
          extra={
            <Button
              size="sm"
              variant="ghost"
              busy={find.pending || runFind?.status === "finding"}
              disabled={!finder || find.disabled || runFind?.status === "finding"}
              {...(finder ? {} : { tip: "No provider is ready to look" })}
              onClick={() => finder && void find.run({ projectId, ...finder })}
            >
              {!find.pending && runFind?.status !== "finding" && <PIcon name="search" />}
              Find run command
            </Button>
          }
          onSave={save}
        />
        {runFind?.status === "finding" && (
          <Row
            title={
              <>
                <Spinner size={14} /> Looking at the project…
              </>
            }
            desc="Reading its manifests. Nothing is run or installed."
          />
        )}
        {suggestion && runFind && (
          <Row
            title={
              <>
                Found <span className={parts.mono}>{suggestion.run}</span>
              </>
            }
            desc={`${suggestion.reason}${suggestion.beforeEachRun ? ` · Before each run: ${suggestion.beforeEachRun}` : ""} · ${suggestion.confidence} confidence`}
          >
            <Button
              size="sm"
              variant="key"
              disabled={set.disabled}
              onClick={() =>
                void set.run({
                  projectId,
                  run: suggestion.run,
                  beforeEachRun: suggestion.beforeEachRun ?? null,
                  ...(suggestion.cwd ? { cwd: suggestion.cwd } : {}),
                })
              }
            >
              Use it
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={dismiss.disabled}
              onClick={() => void dismiss.run({ runFindId: runFind.id })}
            >
              Dismiss
            </Button>
          </Row>
        )}
      </Rows>
      {runFind?.status === "failed" && (
        <Problem text={`Couldn't find one · ${runFind.error ?? "no reason given"}`} />
      )}
      {(set.error || find.error) && <Problem text={(set.error ?? find.error) as string} />}
    </Group>
  );
}

export function ChecksGroup({ projectId }: { projectId: ProjectId }) {
  const { checks } = useProjectTopic(projectId);
  const suggest = useEngineQuery("checks.suggest", { projectId });
  const save = useCommand("checks.save");
  const enable = useCommand("checks.setEnabled");
  const reapprove = useCommand("checks.reapprove");
  const have = new Set(checks.map((c) => c.command));
  const fresh = (suggest.data?.suggestions ?? []).filter((s) => !have.has(s.command));
  const add = (draft: CheckDraft) => void save.run({ projectId, draft });
  return (
    <Group title="Checks" meta="They prove a thread is done before it reaches your Inbox">
      {checks.length > 0 || fresh.length > 0 ? (
        <Rows>
          {checks.map((c) => (
            <Row
              key={c.id}
              title={<span className={parts.mono}>{c.command}</span>}
              desc={
                c.state === "needsReapproval"
                  ? `${c.name} · its files changed, so it waits for you to approve it again`
                  : c.name
              }
            >
              {c.state === "needsReapproval" && (
                <Button
                  size="sm"
                  disabled={reapprove.disabled}
                  onClick={() => void reapprove.run({ checkId: c.id as CheckId })}
                >
                  Approve again
                </Button>
              )}
              <Switch
                on={c.state !== "disabled"}
                label={`Run ${c.name}`}
                disabled={enable.disabled}
                onChange={(on) => void enable.run({ checkId: c.id as CheckId, enabled: on })}
              />
            </Row>
          ))}
          {fresh.map((s) => (
            <Row
              key={s.command}
              title={<span className={parts.mono}>{s.command}</span>}
              desc={`Found in the project · ${s.name}`}
            >
              <Button size="sm" disabled={save.disabled} onClick={() => add(s as CheckDraft)}>
                Add
              </Button>
            </Row>
          ))}
        </Rows>
      ) : (
        <Calm>
          {suggest.loading
            ? "Looking for checks…"
            : "No checks yet, and none found in the project."}
        </Calm>
      )}
      <AddCheck
        disabled={save.disabled}
        onAdd={async (d) => Boolean(await save.run({ projectId, draft: d }))}
      />
      {(save.error || enable.error || reapprove.error || suggest.error) && (
        <Problem
          text={(save.error ?? enable.error ?? reapprove.error ?? suggest.error) as string}
        />
      )}
    </Group>
  );
}

function AddCheck({
  onAdd,
  disabled,
}: {
  onAdd: (d: CheckDraft) => Promise<boolean>;
  disabled: boolean;
}) {
  return (
    <div className={parts.addCheck}>
      <Rows>
        <EditableCommand
          title="Add a check"
          setLabel="Add"
          empty="A command that exits 0 when the work is right, like a test run."
          disabled={disabled}
          fields={[
            { key: "command", label: "Command", value: null, placeholder: "pnpm test" },
            { key: "name", label: "Name", value: null, placeholder: "Tests" },
          ]}
          onSave={async (v) =>
            v.command
              ? onAdd({ command: v.command, name: v.name ?? v.command, kind: "candidate" })
              : false
          }
        />
      </Rows>
    </div>
  );
}

export function WorktreeGroup({ projectId }: { projectId: ProjectId }) {
  const { project } = useProjectTopic(projectId);
  const update = useCommand("project.update");
  return (
    <Group title="New worktrees">
      <Rows>
        <EditableCommand
          title="Prepare with"
          empty="Nothing. A new worktree starts as a plain checkout."
          disabled={!project || update.disabled}
          fields={[
            {
              key: "cmd",
              label: "Command",
              value: project?.worktreeSetupCommand,
              placeholder: "pnpm install",
            },
          ]}
          onSave={async (v) =>
            Boolean(await update.run({ projectId, patch: { worktreeSetupCommand: v.cmd ?? null } }))
          }
        />
      </Rows>
      {update.error && <Problem text={update.error} />}
    </Group>
  );
}

export function ChecksRunSection({ projectId }: { projectId: ProjectId }) {
  return (
    <>
      <SectionHead
        title="Checks & Run"
        sub="Run starts your app. Checks prove a thread is done before it lands in your Inbox."
      />
      <TrustAsk projectId={projectId} />
      <RunGroup projectId={projectId} />
      <ChecksGroup projectId={projectId} />
      <WorktreeGroup projectId={projectId} />
    </>
  );
}

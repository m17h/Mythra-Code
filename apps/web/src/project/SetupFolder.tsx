// The first step of Add project: the folder (a repository or a plain folder that exists), adopted
// with `project.add`; the engine says what's wrong with a path. For a project that exists already,
// what the engine found in it.
import type { ProjectId } from "@mythra/protocol";
import { type FormEvent, type RefObject, useEffect, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { TextField } from "../ui/Field.tsx";
import { Icon } from "../ui/Icon.tsx";
import { EditableCommand } from "./Commands.tsx";
import { useEngineQuery, useInstructions, useProjectTopic, useSkills } from "./data.ts";
import styles from "./Layer.module.css";
import { Group, Rows, SectionHead } from "./parts.tsx";

/** What a step does before the user leaves it with Next or Done; false keeps them on it. */
export interface StepHandle {
  beforeLeave: () => Promise<boolean>;
}

export function FolderStep({
  projectId,
  handle,
  onAdded,
  setBusy,
}: {
  projectId: ProjectId | undefined;
  handle: RefObject<StepHandle | null>;
  onAdded: (id: string) => void;
  setBusy: (busy: boolean) => void;
}) {
  useEffect(() => {
    handle.current = null;
  }, [handle]);
  return projectId ? (
    <Found projectId={projectId} />
  ) : (
    <NewFolder onAdded={onAdded} setBusy={setBusy} />
  );
}

function NewFolder({
  onAdded,
  setBusy,
}: {
  onAdded: (id: string) => void;
  setBusy: (busy: boolean) => void;
}) {
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const add = useCommand("project.add");
  const folder = path.trim();
  const guess = folder.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!folder) return;
    setBusy(true);
    const done = await add.run({ path: folder, ...(name.trim() ? { name: name.trim() } : {}) });
    setBusy(false);
    if (done) onAdded(String(done.result.projectId));
  };
  return (
    <>
      <SectionHead
        title="Folder"
        sub="A folder you work in. A Git repository gives each thread its own worktree; a plain folder works too. Mythra looks at it and fills in what it can."
      />
      <form id="setup-folder" className={`${styles.fields} ${styles.form}`} onSubmit={submit}>
        <TextField
          data-autofocus=""
          label="Folder"
          placeholder="C:\\dev\\my-app"
          value={path}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setPath(e.target.value)}
          error={add.error}
          hint={add.error ? undefined : "The full path to a folder that exists."}
        />
        <TextField
          label="Name"
          placeholder={guess || "my-app"}
          value={name}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setName(e.target.value)}
          hint="Optional. The folder's name if you leave it empty."
        />
      </form>
    </>
  );
}

function Found({ projectId }: { projectId: ProjectId }) {
  const { project, runConfig } = useProjectTopic(projectId);
  const overview = useInstructions(projectId);
  const suggest = useEngineQuery("checks.suggest", { projectId });
  const skills = useSkills(projectId);
  const update = useCommand("project.update");
  const files = overview.data?.layers.filter((l) => l.scope === "project") ?? [];
  const has = (name: string) => files.some((f) => f.relPath === name);
  const checks = suggest.data?.suggestions.length ?? 0;
  const facts: [boolean, string][] = [
    [project?.kind === "git", project?.kind === "git" ? "A Git repository" : "A plain folder"],
    [has("AGENTS.md"), has("AGENTS.md") ? "AGENTS.md" : "No AGENTS.md yet"],
    [has("CLAUDE.md"), has("CLAUDE.md") ? "CLAUDE.md" : "No CLAUDE.md yet"],
    [Boolean(runConfig?.run), runConfig?.run ? `Run: ${runConfig.run}` : "No Run command yet"],
    [
      checks > 0,
      checks ? `${checks} ${checks === 1 ? "check" : "checks"} to suggest` : "No checks found",
    ],
    [
      Boolean(skills.data?.length),
      skills.data ? `${skills.data.length} skills agents can use` : "Looking for skills…",
    ],
  ];
  return (
    <>
      <SectionHead title="Folder" sub="Mythra looked at the folder and filled in what it could." />
      <Group>
        <Rows>
          <EditableCommand
            title="Name"
            empty=""
            disabled={!project || update.disabled}
            fields={[{ key: "name", label: "Name", value: project?.name, placeholder: "my-app" }]}
            onSave={async (v) =>
              v.name ? Boolean(await update.run({ projectId, patch: { name: v.name } })) : false
            }
          />
        </Rows>
      </Group>
      <Group title="What Mythra found">
        <div className={styles.detect}>
          {facts.map(([ok, text]) => (
            <div key={text}>
              <span className={ok ? styles.found : styles.notFound}>
                <Icon name={ok ? "check-circle" : "circle"} size={14} />
              </span>
              <span>{text}</span>
            </div>
          ))}
        </div>
      </Group>
    </>
  );
}

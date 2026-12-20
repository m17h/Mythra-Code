// The first step of Add project: a folder that exists (a repository or a plain folder), adopted with
// `project.add`, or a new empty one made with `project.create` (and `git init` if asked). The
// desktop app adds "Browse…"; the engine says what's wrong with a path. For a project that exists
// already, what the engine found in it.
import type { ProjectId } from "@mythra/protocol";
import { type FormEvent, type RefObject, useEffect, useId, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { Button } from "../ui/Button.tsx";
import { TextField } from "../ui/Field.tsx";
import { Icon } from "../ui/Icon.tsx";
import { EditableCommand } from "./Commands.tsx";
import { useEngineQuery, useInstructions, useProjectTopic, useSkills } from "./data.ts";
import styles from "./Layer.module.css";
import { type CardOption, Cards, Group, Row, Rows, SectionHead, Switch } from "./parts.tsx";
import { canPickFolder, pickFolder } from "./pickFolder.ts";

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

type Mode = "existing" | "create";

const MODES: readonly CardOption<Mode>[] = [
  {
    value: "existing",
    title: "A folder you have",
    desc: "A repository or any folder that exists.",
  },
  {
    value: "create",
    title: "A new folder",
    desc: "An empty folder, with a Git repository if you like.",
  },
];

function NewFolder({
  onAdded,
  setBusy,
}: {
  onAdded: (id: string) => void;
  setBusy: (busy: boolean) => void;
}) {
  const [mode, setMode] = useState<Mode>("existing");
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [git, setGit] = useState(true);
  const add = useCommand("project.add");
  const create = useCommand("project.create");
  const folder = path.trim();
  const newName = name.trim();
  const guess = folder.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const sep = folder.includes("/") && !folder.includes("\\") ? "/" : "\\";
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!folder || (mode === "create" && !newName)) return;
    setBusy(true);
    const done =
      mode === "existing"
        ? await add.run({ path: folder, ...(newName ? { name: newName } : {}) })
        : await create.run({ parent: folder, name: newName, git });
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
        <Cards label="Which folder" options={MODES} value={mode} onChange={setMode} />
        {mode === "existing" ? (
          <>
            <FolderField
              label="Folder"
              value={path}
              onChange={setPath}
              error={add.error}
              hint="The full path to a folder that exists."
              pickTitle="Choose the project folder"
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
          </>
        ) : (
          <>
            <FolderField
              label="Create in"
              value={path}
              onChange={setPath}
              error={create.error}
              hint="The folder the new one goes in."
              pickTitle="Choose where to create the folder"
            />
            <TextField
              label="Folder name"
              placeholder="my-app"
              value={name}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setName(e.target.value)}
              hint={
                folder && newName
                  ? `Creates ${folder.replace(/[\\/]+$/, "")}${sep}${newName}`
                  : "It must not exist yet, or be empty."
              }
            />
            <Rows>
              <Row title="Start a Git repository" desc="Each thread then gets its own worktree.">
                <Switch on={git} label="Start a Git repository" onChange={setGit} />
              </Row>
            </Rows>
          </>
        )}
      </form>
    </>
  );
}

/** A path field with "Browse…" (the shell's folder picker) in the desktop app. */
function FolderField({
  label,
  value,
  onChange,
  error,
  hint,
  pickTitle,
}: {
  label: string;
  value: string;
  onChange: (path: string) => void;
  error: string | undefined;
  hint: string;
  pickTitle: string;
}) {
  const note = useId();
  const canPick = canPickFolder();
  const browse = async () => {
    const picked = await pickFolder(pickTitle);
    if (picked) onChange(picked);
  };
  return (
    <div>
      <div className={canPick ? styles.pathRow : undefined}>
        <TextField
          data-autofocus=""
          label={label}
          placeholder={"C:\\dev\\my-app"}
          value={value}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={note}
        />
        {canPick && <Button onClick={() => void browse()}>Browse…</Button>}
      </div>
      <p id={note} className={error ? styles.noteError : styles.note}>
        {error ?? hint}
      </p>
    </div>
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

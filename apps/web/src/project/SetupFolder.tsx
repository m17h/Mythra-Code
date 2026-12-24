// The first step of Add project: a folder that exists, adopted with `project.add` (which makes a plain
// folder a Git repository); a new empty one made with `project.create`: always a Git repository, and a
// private one on GitHub if asked (SetupGitHub.tsx); or a repository to clone (SetupClone.tsx). The desktop
// app adds "Browse…"; the engine says
// what's wrong with a path. For a project that exists already, what the engine found in it.
import type { ProjectId } from "@mythra/protocol";
import { type FormEvent, type RefObject, useEffect, useId, useState } from "react";
import { useCommand } from "../data/commands.ts";
import type { CardOption } from "../settings/parts.tsx";
import { useCapability } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { TextField } from "../ui/Field.tsx";
import { Icon } from "../ui/Icon.tsx";
import { IS_MAC } from "../ui/keys.ts";
import { EditableCommand } from "./Commands.tsx";
import { useEngineQuery, useInstructions, useProjectTopic, useSkills } from "./data.ts";
import { GitSetupOutcome } from "./GitSetupOutcome.tsx";
import type { GitAdded } from "./gitSetup.ts";
import styles from "./Layer.module.css";
import { Cards, Group, Problem, Rows, SectionHead } from "./parts.tsx";
import { canPickFolder, pickFolder } from "./pickFolder.ts";
import { CloneProgress, CloneSourceFields, useClone } from "./SetupClone.tsx";
import {
  GitHubOutcome,
  GitHubRepoFields,
  type GitHubResult,
  useGitHubRepo,
} from "./SetupGitHub.tsx";

/** What a step does before the user leaves it with Next or Done; false keeps them on it. */
export interface StepHandle {
  beforeLeave: () => Promise<boolean>;
}

export function FolderStep({
  projectId,
  github,
  git,
  handle,
  onAdded,
  setBusy,
  bare,
}: {
  projectId: ProjectId | undefined;
  /** What became of the GitHub repository, for a project just made with one. */
  github: GitHubResult | undefined;
  /** What Mythra did about the folder's Git, for a project just added. */
  git?: GitAdded | undefined;
  handle: RefObject<StepHandle | null>;
  onAdded: (id: string, github?: GitHubResult, git?: GitAdded) => void;
  setBusy: (busy: boolean) => void;
  /** Without its heading, for a screen that has its own (the first-run setup). */
  bare?: boolean;
}) {
  useEffect(() => {
    handle.current = null;
  }, [handle]);
  return projectId ? (
    <Found projectId={projectId} github={github} git={git} />
  ) : (
    <NewFolder onAdded={onAdded} setBusy={setBusy} bare={bare} />
  );
}

type Mode = "existing" | "create" | "clone";

const MODES: readonly CardOption<Mode>[] = [
  {
    value: "existing",
    title: "A folder you have",
    desc: "Mythra sets up Git in it if it has none.",
  },
  {
    value: "create",
    title: "A new folder",
    desc: "An empty folder, set up as a Git repository.",
  },
];

const CLONE: CardOption<Mode> = {
  value: "clone",
  title: "Clone a repository",
  desc: "Copies one from GitHub to a new folder.",
};

function NewFolder({
  onAdded,
  setBusy,
  bare,
}: {
  onAdded: (id: string, github?: GitHubResult, git?: GitAdded) => void;
  setBusy: (busy: boolean) => void;
  bare: boolean | undefined;
}) {
  const [mode, setMode] = useState<Mode>("existing");
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const add = useCommand("project.add");
  const create = useCommand("project.create");
  const folder = path.trim();
  const newName = name.trim();
  const repo = useGitHubRepo(newName, mode === "create");
  const clones = useCapability("remotes");
  const clone = useClone(mode === "clone");
  const guess = folder.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const sep = folder.includes("/") && !folder.includes("\\") ? "/" : "\\";
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!folder || (mode === "create" && (!newName || repo.problem))) return;
    setBusy(true);
    if (mode === "clone") {
      const made = await clone.run(folder);
      setBusy(false);
      const { projectId, problem } = made ?? {};
      if (projectId) onAdded(projectId, problem ? { state: "cloned", problem } : undefined);
      return;
    }
    if (mode === "existing") {
      const done = await add.run({ path: folder, ...(newName ? { name: newName } : {}) });
      setBusy(false);
      if (done) onAdded(String(done.result.projectId), undefined, done.result);
      return;
    }
    const github = repo.on ? { github: { name: repo.name } } : {};
    const done = await create.run({ parent: folder, name: newName, ...github });
    setBusy(false);
    if (done) onAdded(String(done.result.projectId), done.result.github);
  };
  return (
    <>
      {!bare && (
        <SectionHead
          title="Folder"
          sub="A folder you work in. Each thread gets its own copy of it, through Git. Mythra looks at the folder and fills in what it can."
        />
      )}
      <form id="setup-folder" className={`${styles.fields} ${styles.form}`} onSubmit={submit}>
        <Cards
          label="Which folder"
          options={clones ? [...MODES, CLONE] : MODES}
          value={mode}
          onChange={setMode}
        />
        {mode === "existing" ? (
          <>
            <FolderField
              label="Folder"
              value={path}
              onChange={setPath}
              error={add.error}
              hint="The full path. Without Git, Mythra makes a repository there and commits your files, but no secrets or very large files."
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
        ) : mode === "clone" && clone.running ? (
          <CloneProgress clone={clone} />
        ) : mode === "clone" ? (
          <>
            {clone.error && <Problem text={clone.error} />}
            <CloneSourceFields clone={clone} />
            <FolderField
              label="Clone into"
              value={path}
              onChange={setPath}
              error={undefined}
              hint="The folder the new one goes in."
              pickTitle="Choose where to put the repository"
            />
            <TextField
              label="Folder name"
              placeholder="my-app"
              value={clone.name}
              autoComplete="off"
              onChange={(e) => clone.setName(e.target.value)}
              hint={
                folder && clone.name
                  ? `Creates ${folder.replace(/[\\/]+$/, "")}${sep}${clone.name}`
                  : "The repository's name until you change it."
              }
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
            <GitHubRepoFields repo={repo} />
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
          placeholder={IS_MAC ? "/Users/you/my-app" : "C:\\dev\\my-app"}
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

function Found({
  projectId,
  github,
  git,
}: {
  projectId: ProjectId;
  github: GitHubResult | undefined;
  git: GitAdded | undefined;
}) {
  const { project, runConfig } = useProjectTopic(projectId);
  const overview = useInstructions(projectId);
  const suggest = useEngineQuery("checks.suggest", { projectId });
  const skills = useSkills(projectId);
  const update = useCommand("project.update");
  const files = overview.data?.layers.filter((l) => l.scope === "project") ?? [];
  const has = (name: string) => files.some((f) => f.relPath === name);
  const checks = suggest.data?.suggestions.length ?? 0;
  const first = runConfig?.commands[0];
  const facts: [boolean, string][] = [
    [project?.kind === "git", project?.kind === "git" ? "A Git repository" : "No Git here yet"],
    [has("AGENTS.md"), has("AGENTS.md") ? "AGENTS.md" : "No AGENTS.md yet"],
    [has("CLAUDE.md"), has("CLAUDE.md") ? "CLAUDE.md" : "No CLAUDE.md yet"],
    [Boolean(first), first ? `Run: ${first.run}` : "No Run command yet"],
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
      {github && <GitHubOutcome outcome={github} />}
      {git && <GitSetupOutcome added={git} />}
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

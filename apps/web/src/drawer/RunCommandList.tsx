import type { ProjectId, RunCommand, RunCommandDraft } from "@mythra/protocol";
import { type FormEvent, useEffect, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { useEngineQuery } from "../project/data.ts";
import { Group, Problem, parts, Row, Rows } from "../project/parts.tsx";
import { Button, IconButton, Kbd } from "../ui/Button.tsx";
import { TextField } from "../ui/Field.tsx";
import { Menu, MenuItem } from "../ui/Menu.tsx";
import { useRunConfig } from "./data.ts";
import styles from "./RunCommands.module.css";

type Draft = RunCommandDraft & { id?: RunCommand["id"] };

/**
 * A project's Run commands, in the thread's Run dialog and in the project's settings: add, edit,
 * remove, and choose the one Run starts. Below them, what the project's files point to, which the
 * user adds with one press. Saving is the user's approval; nothing here runs anything.
 */
export function RunCommandList({ projectId, threadId }: { projectId: string; threadId?: string }) {
  const { config } = useRunConfig(projectId);
  const edit = useCommand("runConfig.edit");
  const [open, setOpen] = useState<string | null>(null);
  const suggest = useEngineQuery("runConfig.suggest", {
    projectId: projectId as ProjectId,
    ...(threadId ? { threadId } : {}),
  });
  const commands = config?.commands ?? [];
  const { refresh } = suggest;
  // biome-ignore lint/correctness/useExhaustiveDependencies: what's saved is no longer suggested
  useEffect(refresh, [config?.updatedAt]);

  const project = { projectId: projectId as ProjectId };
  const save = async (command: Draft) => {
    const ok = Boolean(await edit.run({ ...project, save: [command] }));
    if (ok) setOpen(null);
  };
  const taken = (name: string, id?: string) =>
    commands.some((c) => c.id !== id && c.name.toLowerCase() === name.toLowerCase());
  const suggestions = suggest.data?.suggestions ?? [];

  return (
    <>
      {commands.length > 0 && (
        <Rows>
          {commands.map((c, i) =>
            open === c.id ? (
              <CommandForm
                key={c.id}
                command={c}
                taken={taken}
                busy={edit.pending}
                save={save}
                cancel={() => setOpen(null)}
              />
            ) : (
              <Row
                key={c.id}
                title={
                  <>
                    {c.name}
                    {i === 0 && (
                      <span className={parts.tag}>
                        Default <Kbd keys="F5" />
                      </span>
                    )}
                  </>
                }
                desc={<Facts command={c} />}
              >
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Edit ${c.name}`}
                  disabled={edit.disabled}
                  onClick={() => setOpen(c.id)}
                >
                  Edit
                </Button>
                <Menu
                  label={`More for ${c.name}`}
                  align="end"
                  trigger={(p) => (
                    <IconButton {...p} icon="more" size="sm" label={`More for ${c.name}`} />
                  )}
                >
                  <MenuItem
                    icon="play"
                    disabled={i === 0 || edit.disabled}
                    reason="Run starts this one already"
                    onSelect={() => void edit.run({ ...project, makeDefault: c.name })}
                  >
                    Make default
                  </MenuItem>
                  <MenuItem
                    icon="x"
                    negative
                    disabled={edit.disabled}
                    onSelect={() => void edit.run({ ...project, remove: [c.id] })}
                  >
                    Remove
                  </MenuItem>
                </Menu>
              </Row>
            ),
          )}
        </Rows>
      )}
      {suggestions.length > 0 && (
        <Group title={commands.length ? "Also in this project" : "Found in this project"}>
          <Rows>
            {suggestions.map((s) => {
              const { reason, ...command } = s;
              return (
                <Row
                  key={`${s.cwd ?? ""}:${s.run}`}
                  title={s.name}
                  desc={<Facts command={command} reason={reason} />}
                >
                  <Button
                    size="sm"
                    aria-label={`Add ${s.name}`}
                    disabled={edit.disabled}
                    onClick={() => void save(command)}
                  >
                    Add
                  </Button>
                </Row>
              );
            })}
          </Rows>
        </Group>
      )}
      {!commands.length && suggest.data && !suggestions.length && open !== "new" && (
        <p className={parts.calm}>Nothing in this project's files says how it starts.</p>
      )}
      <Group>
        {open === "new" ? (
          <Rows>
            <CommandForm
              taken={taken}
              busy={edit.pending}
              save={save}
              cancel={() => setOpen(null)}
            />
          </Rows>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            icon="plus"
            disabled={edit.disabled}
            onClick={() => setOpen("new")}
          >
            Add a command
          </Button>
        )}
      </Group>
      {edit.error && <Problem text={edit.error} />}
    </>
  );
}

function Facts({ command: c, reason }: { command: RunCommandDraft; reason?: string }) {
  return (
    <>
      <span className={parts.mono}>{c.run}</span>
      {c.cwd && (
        <>
          {" in "}
          <span className={parts.mono}>{c.cwd}</span>
        </>
      )}
      {c.beforeEachRun && (
        <>
          {" · after "}
          <span className={parts.mono}>{c.beforeEachRun}</span>
        </>
      )}
      {c.url && ` · opens ${c.url}`}
      {reason && ` · ${reason}`}
    </>
  );
}

const FIELDS = [
  { key: "name", label: "Name", placeholder: "App", hint: undefined },
  { key: "run", label: "Command", placeholder: "pnpm dev", hint: undefined },
  {
    key: "beforeEachRun",
    label: "Before each run",
    placeholder: "pnpm install",
    hint: "Optional. Runs first, every time; if it fails, the command doesn't start.",
  },
  {
    key: "cwd",
    label: "In folder",
    placeholder: "apps/web",
    hint: "Optional, inside the project.",
  },
  {
    key: "url",
    label: "Page to open",
    placeholder: "http://localhost:3000",
    hint: "Optional. Without it, Open uses the first local address the command prints.",
  },
] as const;

function CommandForm({
  command,
  taken,
  busy,
  save,
  cancel,
}: {
  command?: RunCommand;
  taken: (name: string, id?: string) => boolean;
  busy: boolean;
  save: (command: Draft) => Promise<void>;
  cancel: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(FIELDS.map((f) => [f.key, command?.[f.key] ?? ""])),
  );
  const [checked, setChecked] = useState(false);
  const v = (key: (typeof FIELDS)[number]["key"]) => (values[key] ?? "").trim();
  const errors: Record<string, string | undefined> = {
    name: !v("name")
      ? "Give it a name."
      : taken(v("name"), command?.id)
        ? "Another command has this name."
        : undefined,
    run: v("run") ? undefined : "Enter the command to run.",
    url:
      v("url") && !/^https?:\/\/[^\s/]/i.test(v("url"))
        ? "Start it with http:// or https://."
        : undefined,
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setChecked(true);
    if (Object.values(errors).some(Boolean)) return;
    void save({
      ...(command ? { id: command.id } : {}),
      name: v("name"),
      run: v("run"),
      beforeEachRun: v("beforeEachRun") || null,
      ...(v("cwd") ? { cwd: v("cwd") } : {}),
      ...(v("url") ? { url: v("url") } : {}),
    });
  };
  return (
    <Row title={command ? `Edit ${command.name}` : "New command"} col>
      <form onSubmit={submit} className={`${parts.fieldsForm} ${styles.form}`}>
        {FIELDS.map((f, i) => (
          <TextField
            key={f.key}
            autoFocus={i === 0}
            label={f.label}
            placeholder={f.placeholder}
            hint={f.hint}
            error={checked ? errors[f.key] : undefined}
            value={values[f.key] ?? ""}
            autoComplete="off"
            onChange={(e) => setValues((now) => ({ ...now, [f.key]: e.target.value }))}
          />
        ))}
        <span className={`${parts.formActions} ${styles.formActions}`}>
          <Button size="sm" variant="key" type="submit" busy={busy}>
            Save
          </Button>
          <Button size="sm" variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </span>
      </form>
    </Row>
  );
}

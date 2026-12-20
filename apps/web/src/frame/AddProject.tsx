import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { TextField } from "../ui/Field.tsx";

/**
 * Add project: the folder's path, then a new thread in it. A minimal dialog until the Add project
 * layer (project setup, rule 10) is built; the engine checks the folder and says what's wrong.
 */
export function useAddProject() {
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState("");
  const add = useCommand("project.add");
  const navigate = useNavigate();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const folder = path.trim();
    if (!folder) return;
    const done = await add.run({ path: folder });
    if (!done) return;
    setOpen(false);
    setPath("");
    void navigate({ to: "/new", search: { project: done.result.projectId } });
  };

  const dialog = (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title="Add project"
      description="A folder you work in. Every thread, agent and check in it shows up in the sidebar."
      actions={
        <>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button
            variant="key"
            type="submit"
            form="add-project"
            busy={add.pending}
            disabled={add.disabled || !path.trim()}
          >
            Add project
          </Button>
        </>
      }
    >
      <form id="add-project" onSubmit={submit} style={{ marginTop: "var(--sp-16)" }}>
        <TextField
          data-autofocus=""
          label="Folder"
          placeholder="C:\\dev\\my-app"
          value={path}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setPath(e.target.value)}
          error={add.error}
          hint={add.error ? undefined : "The full path to the project's folder."}
        />
      </form>
    </Dialog>
  );
  return { open: () => setOpen(true), dialog };
}

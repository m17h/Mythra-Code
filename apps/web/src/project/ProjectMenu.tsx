import type { EntityOf } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { useNavigate } from "@tanstack/react-router";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { openRemoveProject } from "../frame/cleanup/RemoveProject.tsx";
import { planPath } from "../plan/nav.ts";
import { useCapability } from "../thread-about/data.ts";
import { IconButton } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { SHOW_IN_FILES } from "../ui/keys.ts";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import { useToast } from "../ui/Toast.tsx";
import { message } from "./data.ts";
import { useProjectNav } from "./nav.ts";

/** The project row's menu in the sidebar: its plan, its page by section, setting it up again, its folder, and removing it. */
export function ProjectMenu({ project }: { project: EntityOf<"project"> }) {
  const nav = useProjectNav();
  const navigate = useNavigate();
  const client = useClient();
  const toast = useToast();
  const plans = useCapability("plans");
  const shows = useCapability("fileLinks");
  const canShow = useCanCall("host.reveal");
  const removes = useCapability("cleanup");
  const canRemove = useCanCall("cleanup.remove");
  const id = project.id;
  const show = () =>
    void client
      .call("host.reveal", { projectId: id as ProjectId })
      .catch((err: unknown) => toast({ text: `Couldn't show the folder. ${message(err)}` }));
  return (
    <Menu
      label={`More for ${project.name}`}
      trigger={(p) => (
        <IconButton
          {...p}
          data-row-action=""
          tabIndex={-1}
          size="sm"
          icon="more"
          label={`More for ${project.name}`}
          tip="Project settings and more"
        />
      )}
    >
      {plans && (
        <>
          <MenuItem icon="board" onSelect={() => void navigate(planPath(id))}>
            Plan
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      <MenuItem
        icon={<Icon name="book-closed" size={14} />}
        onSelect={() => nav.openSettings(id, "instructions")}
      >
        Instructions
      </MenuItem>
      <MenuItem icon="agents" onSelect={() => nav.openSettings(id, "agents")}>
        Agents
      </MenuItem>
      <MenuItem
        icon={<Icon name="checks" size={14} />}
        onSelect={() => nav.openSettings(id, "checks")}
      >
        Checks & Run
      </MenuItem>
      <MenuItem
        icon={<Icon name="sparkle" size={14} />}
        onSelect={() => nav.openSettings(id, "skills")}
      >
        Skills
      </MenuItem>
      <MenuItem icon="sliders" onSelect={() => nav.openSettings(id, "general")}>
        General
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon="pencil" onSelect={() => nav.openSetup(id, "instructions")}>
        Set up again…
      </MenuItem>
      {shows && (
        <MenuItem
          icon="folder"
          disabled={!canShow || project.state === "missing"}
          {...(project.state === "missing" ? { reason: "Mythra can't find its folder." } : {})}
          onSelect={show}
        >
          {SHOW_IN_FILES}
        </MenuItem>
      )}
      {removes && (
        <>
          <MenuSeparator />
          <MenuItem
            icon="x-circle"
            negative
            disabled={!canRemove}
            onSelect={() => openRemoveProject(project)}
          >
            Remove from Mythra…
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

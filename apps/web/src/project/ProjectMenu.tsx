import type { EntityOf } from "@mythra/client";
import { IconButton } from "../ui/Button.tsx";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import { PIcon } from "./icons.tsx";
import { useProjectNav } from "./nav.ts";

/** The project row's menu in the sidebar: its page, by section, and setting it up again. */
export function ProjectMenu({ project }: { project: EntityOf<"project"> }) {
  const nav = useProjectNav();
  const id = project.id;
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
      <MenuItem icon={<PIcon name="book" />} onSelect={() => nav.openSettings(id, "instructions")}>
        Instructions
      </MenuItem>
      <MenuItem icon="agents" onSelect={() => nav.openSettings(id, "agents")}>
        Agents
      </MenuItem>
      <MenuItem icon={<PIcon name="checks" />} onSelect={() => nav.openSettings(id, "checks")}>
        Checks & Run
      </MenuItem>
      <MenuItem icon={<PIcon name="sparkle" />} onSelect={() => nav.openSettings(id, "skills")}>
        Skills
      </MenuItem>
      <MenuItem icon="sliders" onSelect={() => nav.openSettings(id, "general")}>
        General
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon="pencil" onSelect={() => nav.openSetup(id, "instructions")}>
        Set up again…
      </MenuItem>
    </Menu>
  );
}

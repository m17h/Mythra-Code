import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { userProjects } from "../data/chats.ts";
import { useProjects } from "../data/hooks.ts";
import { useCapability } from "../thread-about/data.ts";
import { Menu, MenuItem, MenuSeparator, type TriggerProps } from "../ui/Menu.tsx";
import { useAddProject } from "./AddProject.tsx";
import styles from "./Sidebar.module.css";
import { initials } from "./threads.ts";

/**
 * New thread is where you choose what the thread is about (decisions/0017): a chat, one of the
 * projects (in the sidebar's order), or a project to add. Every New thread button opens it; Ctrl+N and
 * the palette's New thread go straight to the last choice (routes/NewThreadPage.tsx). An engine
 * without chats leaves nothing to choose here, so there the button does that too.
 */
export function NewThreadMenu({
  trigger,
}: {
  trigger: (props: Partial<TriggerProps> & Pick<TriggerProps, "onClick">) => ReactNode;
}) {
  const navigate = useNavigate();
  const { projects } = useProjects();
  const addProject = useAddProject();
  const chatsOn = useCapability("chats");
  if (!chatsOn) return trigger({ onClick: () => void navigate({ to: "/new" }) });
  const list = userProjects(projects);
  return (
    <Menu label="New thread" trigger={trigger}>
      <MenuItem
        icon="chat"
        sub="no project"
        onSelect={() => void navigate({ to: "/new", search: { chat: true } })}
      >
        Chat
      </MenuItem>
      <MenuSeparator />
      {list.map((p) => (
        <MenuItem
          key={p.id}
          icon={
            <span className={styles.tile} aria-hidden="true">
              {initials(p.name)}
            </span>
          }
          onSelect={() => void navigate({ to: "/new", search: { project: p.id } })}
        >
          {p.name}
        </MenuItem>
      ))}
      {list.length > 0 && <MenuSeparator />}
      <MenuItem icon="folder-plus" onSelect={addProject.open}>
        Add project…
      </MenuItem>
    </Menu>
  );
}

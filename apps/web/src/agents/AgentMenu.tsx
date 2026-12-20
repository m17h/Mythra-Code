// A sub-agent's ⋯ in the toolbar (screens.md › A sub-agent's thread): Stop this agent. Stopping is
// the user's to do (decisions/0006 §6); the engine stops its subtree and wakes its parent agent with
// the outcome (subagents.md §5.3).
import { useCommand } from "../data/commands.ts";
import { useSelector } from "../data/hooks.ts";
import { IconButton } from "../ui/Button.tsx";
import { Menu, MenuItem } from "../ui/Menu.tsx";
import { agentState, type Child, isActive } from "./model.ts";

export function AgentMenu({ threadId }: { threadId: string }) {
  const stop = useCommand("child.cancel");
  const task = useSelector((s) => {
    let latest: Child | undefined;
    for (const c of s.entities.childTask.values()) {
      if (c.childThreadId === threadId && (!latest || c.createdAt > latest.createdAt)) latest = c;
    }
    return latest;
  });
  const active = task !== undefined && isActive(agentState(task));
  return (
    <Menu
      label="Agent actions"
      align="end"
      trigger={(p) => <IconButton {...p} icon="more" label="Agent actions" tip="More" />}
    >
      <MenuItem
        icon="stop"
        disabled={!active || stop.disabled}
        onSelect={() => {
          if (task) void stop.run({ childTaskId: task.id as never });
        }}
      >
        Stop this agent
      </MenuItem>
    </Menu>
  );
}

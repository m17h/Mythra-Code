import { Problem } from "../project/parts.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { SETUP_MESSAGE, useAskAgent } from "./askAgent.ts";
import { useRunConfig } from "./data.ts";
import { RunCommandList } from "./RunCommandList.tsx";
import styles from "./RunCommands.module.css";

/**
 * What the thread's Run button starts (screens.md › The Run control). With nothing saved, it's where
 * Run leads: what the project's files point to, or a message that has the agent set it up. Neither
 * asks a model by itself, and nothing runs until Run is pressed.
 */
export function RunCommands({
  open,
  onClose,
  threadId,
  projectId,
  runNow,
}: {
  open: boolean;
  onClose: () => void;
  threadId: string;
  projectId: string;
  /** Starts the default command; absent while something runs. */
  runNow?: (() => void) | undefined;
}) {
  const { config, project } = useRunConfig(projectId);
  const agent = useAskAgent(threadId);
  const first = config?.commands[0];
  const setUp = async () => {
    if (await agent.ask(SETUP_MESSAGE)) onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title={first ? "Run commands" : "Set up Run"}
      description={
        first
          ? `What the Run button starts for ${project?.name ?? "this project"}.`
          : "Choose what the Run button starts. Add one found in the project, or have the agent work it out."
      }
      actions={
        <>
          {!first && (
            <Button
              disabled={!agent.allowed}
              tip="Sends a message in this thread"
              onClick={() => void setUp()}
            >
              Ask the agent to set it up
            </Button>
          )}
          <Button data-autofocus="" variant={first ? "default" : "ghost"} onClick={onClose}>
            {first ? "Done" : "Close"}
          </Button>
          {first && runNow && (
            <Button
              variant="key"
              icon="play"
              onClick={() => {
                onClose();
                runNow();
              }}
            >
              Run {first.name}
            </Button>
          )}
        </>
      }
    >
      <div className={styles.list}>
        {open && <RunCommandList projectId={projectId} threadId={threadId} />}
        {agent.error && <Problem text={agent.error} />}
      </div>
    </Dialog>
  );
}

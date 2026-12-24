// Agents across threads, live (decisions/0022): a small model asked in plain words to start another
// thread, whose own agent starts a sub-agent; then, in a third thread, another provider's is asked what was said there.
import { until } from "../testing/engine-process.ts";
import {
  assistantText,
  CLAUDE,
  CODEX,
  itemsOf,
  state,
  summarize,
  turnOf,
  waitEnded,
} from "./drive.ts";
import { type Ctx, check, newThread } from "./steps.ts";

const ENDED = ["completed", "failed", "interrupted", "cancelled", "abandoned", "unresolved"];
const WORD = "marmalade";

export async function acrossThreads(x: Ctx): Promise<void> {
  const first = await newThread(
    x,
    CLAUDE,
    `Start a new thread called "Lantern plan" for me. Its agent should have a sub-agent reply with the word ${WORD}, without running anything, and then tell me the word.`,
    "start a thread",
  );
  await waitEnded(x.c, first.turnId);
  x.log(`launcher\n${summarize(x.c, first.threadId)}`);
  const launch = await until(
    () =>
      [...state(x.c).entities.threadLaunch.values()].find(
        (l) => l.launcherThreadId === first.threadId,
      ),
    10_000,
    "the launch",
  );
  check(launch.projectId === x.projectId, "it's in the project, as no chat was asked for");
  x.c.subscribe("thread", { threadId: launch.threadId });
  const turnsOf = (id: string) =>
    [...state(x.c).entities.turn.values()].filter((t) => t.threadId === id);
  await until(
    () =>
      turnsOf(launch.threadId).length > 0 &&
      turnsOf(launch.threadId).every((t) => ENDED.includes(String(t.status))) &&
      [...state(x.c).entities.childTask.values()].some(
        (t) => t.parentThreadId === launch.threadId && t.status === "completed",
      ) &&
      assistantText(x.c, launch.threadId).includes(WORD),
    240_000,
    "the new thread to have its sub-agent's answer",
  );
  x.log(`launched ${launch.threadId}\n${summarize(x.c, launch.threadId)}`);

  const third = await newThread(
    x,
    CODEX,
    "Which word did the agent in my Lantern plan thread come up with? Just the word.",
    "ask about a thread",
  );
  await waitEnded(x.c, third.turnId);
  x.log(`reader\n${summarize(x.c, third.threadId)}`);
  check(turnOf(x.c, third.turnId)?.status === "completed", "the reader's turn completed");
  check(assistantText(x.c, third.threadId).toLowerCase().includes(WORD), "it read the word there");
  const tools = JSON.stringify(itemsOf(x.c, third.threadId).filter((i) => i.type === "tool"));
  check(tools.includes("mythra_thread_find"), "it looked for the thread with Mythra's tool");
}

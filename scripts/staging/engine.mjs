// The staging app's engine, asked over its own protocol, the way the app's window asks it.
import { connectClient, httpCall } from "../../apps/engine/src/testing/engine-process.ts";
import { engineJson, until } from "./app.mjs";
import { dataRoot } from "./data.mjs";

/** Connects, subscribes to a topic and gives `work` the client once the engine has answered. */
async function withClient(topic, params, step, work) {
  const client = connectClient(dataRoot);
  try {
    client.subscribe(topic, params);
    await until(() => {
      const [{ phase, reason }] = client.store.getSnapshot().topics.values();
      if (phase === "error") throw new Error(`the engine refused ${topic}: ${reason}`);
      return phase === "live";
    }, step);
    return await work(client, client.store.getSnapshot().entities);
  } finally {
    client.close();
  }
}

const ask = (method, path) => {
  const { port, bootstrapSecret } = engineJson();
  return httpCall(port, bootstrapSecret, method, path, { secret: true });
};

/** The engine's `engine.json`, once that engine is ready. */
export async function readyEngine() {
  const engine = engineJson();
  const health = engine && (await ask("GET", "/health").catch(() => undefined));
  return health?.body.state === "ready" && health.body.pid === engine.pid ? engine : undefined;
}

/** How many things the engine is working on. */
export const activeWork = async () => (await ask("GET", "/admin/status")).body.activeWork;

/** A project with one thread, for the updates to keep. No agent runs in it. */
export const addThread = (folder, step) =>
  withClient("projects", {}, step, async (client) => {
    const { result: project } = await client.call("project.add", { path: folder });
    const { projectId } = project;
    await client.call("project.trust", { projectId, trusted: true });
    const { result } = await client.call("thread.create", {
      projectId,
      title: "Update drill",
      binding: { provider: "claude", model: "haiku", effort: "low", permissionMode: "default" },
      checkout: { kind: "projectFolder" },
    });
    return { projectId, threadId: result.threadId };
  });

/** Ends the first-run setup, as its last button does: from here on the app opens on its main window. */
export const finishSetup = (step) =>
  withClient("settings", {}, step, (client) =>
    client.call("settings.update", { patch: { onboarding: { state: "finished", step: "tour" } } }),
  );

/** Starts the project's Run command: work that goes on until it's stopped. */
export const startRun = ({ projectId, threadId }, step) =>
  withClient("project", { projectId }, step, async (client) => {
    const run = process.platform === "win32" ? "ping -n 3600 127.0.0.1" : "sleep 3600";
    await client.call("runConfig.edit", {
      projectId,
      save: [{ name: "App", run, beforeEachRun: null }],
    });
    await client.call("runSession.start", { threadId });
  });

/** The thread's title, as this engine has it. */
export const threadTitle = ({ threadId }, step) =>
  withClient("thread", { threadId }, step, (_, { thread }) => thread.get(threadId)?.title);

/** How many projects a new user of this engine sees. */
export const projectCount = (step) =>
  withClient("projects", {}, step, (_, { project }) => project.size);

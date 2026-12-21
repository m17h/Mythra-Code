// `chat.create` (decisions/0010, PLAN M3.27): a thread in the chats project, in a new private
// folder of its own (chats.ts). The folder is made before the lane, named after the new thread; a
// command that's refused, or that a retry with the same cmd.id already applied, leaves it removed.
import type { BindingInput, Checkout, TurnInput } from "@mythra/protocol";
import { FREE_LEASE } from "../../lifecycle/lease.ts";
import { verifyInput } from "../../visuals/attachments.ts";
import { chatsProject, dropChatFolder, makeChatFolder } from "../chats.ts";
import { leaseView } from "../leases.ts";
import { type HandlerTable, onGlobal } from "./context.ts";
import { writeRootThread } from "./threads.ts";

interface ChatArgs {
  binding: BindingInput;
  title?: string;
  message?: TurnInput;
}

export const chatHandlers: HandlerTable = {
  "chat.create": async (ctx, a: ChatArgs) => {
    const { core } = ctx;
    const message = await verifyInput(core.ports.blobs, a.message);
    const threadId = core.ports.ids.next("ThreadId");
    const folder = await makeChatFolder(core, threadId);
    try {
      const handled = await onGlobal(ctx, async (tx, at) => {
        const project = await chatsProject(core, tx, at);
        const checkout: Checkout = {
          id: core.ports.ids.next("CheckoutId"),
          rev: 0,
          projectId: project.id,
          kind: "conversationOnly",
          path: folder,
          identity: await core.ports.git.realPath(folder),
          lease: leaseView(FREE_LEASE),
          setup: "none",
          createdAt: at,
        };
        const made = writeRootThread(core, tx, at, {
          project,
          checkout,
          isNew: true,
          binding: a.binding,
          threadId,
          ...(a.title === undefined ? {} : { title: a.title }),
          ...(message ? { message } : {}),
        });
        tx.result = { projectId: project.id, ...made };
      });
      if (handled.commit.duplicate) await dropChatFolder(folder);
      return handled;
    } catch (err) {
      await dropChatFolder(folder);
      throw err;
    }
  },
};

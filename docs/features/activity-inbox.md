# Activity inbox

Choose **Activity** beside **New thread** or search for **Activity inbox** in the command palette. The inbox brings together Chats, project threads and sub-agents on this computer and connected computers you can view. Search by thread title, project, computer or status. With one match, press Enter to open it.

- **Needs you** includes approvals, questions, paused work, uncertain starts, failed runs and messages that failed to send. An agent can continue working while a nonblocking question is open.
- **In progress** includes starting and working agents, running workflows and parents waiting for sub-agents.
- **Finished** includes completed and stopped tasks. **Unread result** means the computer running the task marked the completed thread unread. It makes no claim about the quality of the changes or whether anyone verified them.

Each thread appears once. A request for input takes priority over the ordinary progress indicator. Select a row to open its conversation in the right project and on the right computer. Opening the inbox leaves all tasks running and does not answer requests. Use the conversation's usual controls to respond. A local approval dialog still takes precedence when one is required.

The inbox reflects known task state and outstanding questions. Archived threads, idle threads without pending work and new prompts that have no thread yet are omitted. Completed work can leave this view when a computer restarts or releases a task from memory. Use the project's thread list for older conversations.

## Connected computers

The inbox requests activity while it is open, about every six seconds while the window is visible. **Refresh activity** requests a new snapshot. Both computers need a version of Mythra Code that supports the inbox. Machines that are offline do not contribute cached results.

Each computer applies its existing View and project access rules. It reports thread and project names, task status and sidebar metadata, with no transcript excerpts, commands, approval details, answers or file paths in the activity response. A response is limited to 200 rows per computer and the normal viewer byte limit. The inbox shows a notice if it receives a partial list.

The viewer keeps activity in memory. Choosing a remote row requests the current list again before switching computers, then opens the usual permission-checked remote conversation. Viewing a computer does not grant permission to answer an approval or perform work there.

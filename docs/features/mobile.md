# Phone companion

Follow one open, local Mythra Code thread from a phone for up to 20 minutes. You can read recent messages, see what the agent is doing and suggest a follow-up draft. The agent keeps working on the computer.

## Connect

You need a trusted phone with an SSH client that supports local port forwarding and an existing SSH login to the computer running Mythra Code. Use an SSH host you already trust. The companion does not configure SSH, open firewall ports or connect through a cloud service.

1. On the computer, open a local main thread. Choose **Thread and project actions → Phone companion**. Leave both checkboxes off for viewing and draft suggestions only.
2. Select **Start session**. The dialog shows a temporary loopback address, for example `127.0.0.1:49210`.
3. In your phone's SSH client, connect to that computer. Add a **local** port forward. Use the exact address and port from the dialog on **both** sides. Bind only to `127.0.0.1` on the phone. Keep the SSH connection open.
4. Open the displayed `http://127.0.0.1` address, including its port, in the phone browser. Select **Reveal pairing code** on the computer and enter the code on the phone. Never share it. A successful connection consumes it.
5. Choose **Hide** on desktop to return to the conversation. Select the phone indicator to reopen controls. **Stop sharing** ends the session. Close the phone tab and the SSH tunnel when done.

The companion stays pinned to the thread you chose. The desktop engine updates progress and handles replies even with the dialog hidden. Opening a different thread or computer, losing the desktop controls or reloading the desktop window ends sharing. A stalled desktop exchange times out after 20 seconds. If the desktop stops responding entirely, the local server stops accepting requests after 45 seconds without an update. The session expires after 20 minutes even if you keep using it. Reloading the phone tab loses its in-memory credentials. Stop sharing and start a new session to reconnect.

## What the phone receives

- The thread title, live status, a recent activity title during a run and text from up to six recent messages. Long messages show their last 6,000 characters. Text can contain sensitive information. Images, attachments, raw tool output and project files are not separately served.
- **Enable alerts** shows status changes while the page runs. Vibration and system notifications depend on browser support and permissions. There are no background push notifications.
- **Send draft to desktop** holds one suggestion for review. On desktop, choose **Insert into composer** or **Discard**. Inserting requires an empty composer. Send it yourself after review. Suggestions remain in memory only until you switch threads or close the app, unless you insert them into the composer.

## Optional question answers

Turn on **Allow answers to single, non-secret Codex questions** before connecting to answer one live question at a time. Pick an option or write a short answer. Choose **Review answer**, read the question and your answer, then confirm to send directly to the agent. The app never selects an option for you. Responses may be saved in your conversation. Never enter passwords, API keys or other secrets.

Only single, non-secret questions with a current request on the active Codex turn are eligible. Expired questions, multi-select forms and questions marked private stay on the computer. An expired or failed answer never starts a new turn.

## Optional command decisions

Enable the checkbox **before** starting the session to allow the phone to approve or deny certain Codex commands once. Review the full command and working folder before confirming. A command can change files or use the computer's credentials. The app's command warnings cannot detect every risk.

The phone can answer only an eligible pending request for the selected turn. Requests flagged as compound or destructive, additional access, network grants and other provider decisions stay on desktop. No remembered approvals, permission changes, prompt submission, arbitrary command input or terminal access are exposed. If delivery is uncertain, check the computer before retrying. Stopping sharing does not cancel a command already authorized.

## Connection boundaries

The desktop listens only on a random IPv4 loopback port during an explicit session. The SSH tunnel carries traffic between the two devices. The browser must use the exact displayed host and port, including `127.0.0.1` instead of `localhost`. The server requires same-origin API requests and a one-time code exchanged for an in-memory token. Keep other apps and browser extensions on both devices in mind when sharing private work. Never publish the loopback port through a proxy or a shared tunnel.

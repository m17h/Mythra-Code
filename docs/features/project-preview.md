# Local site previews

Start your development server with **Run**, or use a server that’s already running on this computer. Open the arrow beside **Run** or **Stop** and choose **Preview local site**. Save any edits to the Run command first.

1. Check the address. Mythra Code suggests a local address from the current working folder’s recent terminal output. You can also type one, such as `http://localhost:5173/settings`.
2. Choose a wide or narrow browser window and select **Capture**. The button beside it opens the page in your regular browser for interactive use.
3. Select **Refresh** to capture the page again. Switch between **Previous** and **Latest** to compare the last two snapshots at the same address and window size. Each capture starts a fresh browser session.
4. Click a spot to circle it, or focus the image and use the arrow keys. Hold Shift for larger steps. Write a note and select **Add to draft** to attach the displayed image and append your note to the current draft. Review it before sending. No message is sent automatically.

## Scope and privacy

- Install Chrome, Edge or Chromium in a standard location. Capture runs a separate headless browser with its own temporary profile. It does not use your signed-in session or open a debugging port. Closing the preview discards the comparison. An in-progress capture may finish in the background.
- Use HTTP or HTTPS with `localhost`, `127.0.0.1` or `[::1]` and a port above 1023. Paths are allowed. Credentials, query strings and fragments are excluded. Only load sites you trust. Pages can execute scripts, redirect, load resources and make network requests.
- A snapshot shows the visible page after a short loading interval. It may show a browser error, login screen or an unfinished page. The narrow window is a size preset, without phone emulation. A mark indicates a point in the image and does not activate or inspect a DOM element.
- **Browser console** appears when the browser reports recognized page messages. It shows up to 16 short entries from the start of the log. Missing messages do not establish a clean run. Console entries are never automatically added to the draft.
- Only **Add to draft** saves a screenshot as a regular local image attachment. Inspect it for sensitive information before sharing. Remote projects retain their separate browser preview flow.

## Let an agent request a screenshot

With [project controls](../app-tools.md) enabled, ask the main agent in a local project thread to inspect the site. The saved Run command must be running in the thread’s folder and print a local address on a complete line. The agent can request a wide or narrow screenshot. It cannot supply an address. Mythra Code uses the most recent eligible local origin printed by the current process, dropping any path, query and fragment.

You make two separate decisions on the desktop, even in Full access.

1. Check the address and choose **Capture once** to open it in a fresh browser profile. Choose **Don’t open** to decline. A process can print an unrelated address, so confirm that the port is correct.
2. Inspect the exact screenshot, which may be scaled down to fit the provider bridge. Click to enlarge it. Choose **Share image once** to send it as a tool result or **Keep private** to decline. The tool returns only the approved picture. Browser console messages stay out of the response.

The first card expires after 110 seconds and the second after two minutes. A changed Run process, address, thread ownership or registration cancels delivery. Neither a paired viewer nor the mobile companion can approve these requests. Read-only conversations, sub-agents and unattended runs do not get this tool.

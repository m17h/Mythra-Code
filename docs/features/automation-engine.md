# Running automations

The Mythra Code desktop process needs to stay running. Reloading the interface or using **Run in background** leaves the scheduler running. Scheduled prompts and workflows share a native clock that wakes the app every 30 seconds. Returning to the window or reconnecting a provider also checks for due work. If the computer sleeps through several occurrences, the scheduler starts at most one overdue run per enabled item and calculates the next deadline from the current time.

An automatic run uses the saved provider and permissions. It cannot grant itself extra access. Editing or disabling a prompt during preparation cancels that preparation. Editing or disabling an automatic workflow prevents further steps of the old recipe from starting. A command or model turn already sent can still finish. Use **Stop** to interrupt active work.

## Project folders

When you save a recurring project prompt or an automatic workflow, Mythra Code remembers the project ID and folder on this computer. A different folder under the same ID blocks the next automatic run, even after a restart. The folder is excluded from exported workflow recipes. Manual runs can still target another project.

Older schedules track the folder for the current session. Save them or turn them off and back on to record the folder across restarts. A schedule set to Chats uses the app’s own Chats location.

## After a webview crash

A local automatic workflow made entirely of commands can continue between steps. Each earlier command must have succeeded on its first attempt. The desktop process issues a single-use receipt for the next untouched step. It expires in five minutes. The replacement window waits up to two minutes for readiness and must match the saved recipe, progress, folder, idle runtime and billing settings. Manual workflows, agent steps and runs with device hosting stay outside this recovery path. If the result is uncertain, inspect the project before trying again.

The desktop process remembers which app-start workflows and recurring deadlines it has admitted. Reopening the interface in the same process does not run an app-start workflow a second time. If a recurring prompt or workflow still has a deadline the process already admitted, Mythra Code pauses that schedule and records the interruption. Check the thread and project before turning it back on. A pause can also occur if the clock moves backwards past a previously admitted deadline.

The receipt proves that the run was reserved. The window might have disappeared before the first step started. When the result is unclear, automatically repeating the work could duplicate edits or charges. A command whose delivery could not be confirmed also blocks retries. Inspect the project and make sure the command has stopped before recreating that workflow.

## Implementation

The scheduler and workflow services own execution, cancellation and in-flight reservations. The React hooks attach the current app callbacks and receive stable commands. Readiness changes, native clock events and focus events share the same admission path. The workspace engine owns definitions, deadlines and run history. The desktop subscribes to these records. Active workflow records stay available even when completed history fills up.

Native receipts are in memory, bounded to 16,384 trigger and item pairs. They contain identifiers, deadline numbers and random reservation tickets. Quitting the desktop process clears the receipts. Existing persisted run history, deadlines and unconfirmed-delivery records continue to apply across launches.

This separation covers automatic admission and execution in the main renderer. The Rust clock does not execute the recipes itself. It cannot continue a multi-step workflow while the renderer is unavailable, and the app does not replay interrupted command steps after recovery.

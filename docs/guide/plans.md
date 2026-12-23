# Plans

Turn a checklist into work for your agents. A plan is a Markdown file in your project with checkbox items,
such as a `PLAN.md`:

```md
## Accounts
- [ ] Let people reset their password
- [ ] Add a sign-out button
- [x] Show who is signed in
```

You write it yourself, or ask an agent to write it with you. Any mix of headings and notes is fine.

## Open the plan

Press ⋯ beside the project's name and choose **Plan**. You see three columns:

| Column | What's there |
| --- | --- |
| **To do** | Items nobody is working on. |
| **With agents** | Items an agent has, and what its thread is doing. |
| **Done** | Items that are ticked in the file. |

If the project has several plans, press the file's name to switch. **Edit the plan** opens the file in your
own editor.

## Send items to agents

1. Pick one or more items, up to ten.
2. Add a note for the agent if you like, and choose the model and what it may do.
3. Press **Send**.

Each item gets its own thread and its own copy of the project. The agent gets the item as you wrote it, and
the item becomes the list of what "done" means. Your project needs Git, with at least one commit, for this.

If it costs extra, or may use up your plan, Mythra [asks first](usage.md#before-extra-work-starts).

If some items depend on others, send those later. Items that can safely be done at the same time can be
marked with `[P]`, like `- [ ] [P] Add a sign-out button`. When a plan uses `[P]`, Mythra warns you if you
send items together that don't have it.

## Tick an item

An item isn't done because an agent says so. It's done when its work has landed, and you say so:

- When you [land](receipts.md#keep-it-then-land-it) the work, leave the box to tick the item on.
- Or press **Tick it…** on the plan afterwards.

Mythra shows the change first, and changes only that one checkbox in your file. It never edits the rest.

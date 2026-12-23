# Run your app

Start your project with one button, right from a thread, to try what the agent made.

## Set it up once

Open a thread in the project and press **Run**. Then either:

- Press **Add** beside a command Mythra found in the project, such as **Dev server** or **Tests**.
- Press **Ask the agent to set it up**. The agent works out how your app starts and asks you before it saves.
- Press **Add a command** and type your own.

A project can have several commands. **Run** starts the one marked **Default**. To change them later, press the
arrow beside **Run** and choose **Edit commands…**.

Commands run only in projects you trust. The first time, Mythra asks: press **Trust and run**.

## Run it

| Button | Keys | What it does |
| --- | --- | --- |
| **Run** | `F5` | Starts your app, or restarts it. |
| **Open** | | Opens your app's page in your browser. |
| **Stop** | `Shift+F5` | Stops it. |
| **Show output** | `Ctrl+J` | Shows what your app prints. |

It runs the thread's own copy of the project, so you see that agent's work, not your other files. If your app
has a page, **Open** appears once it's ready. The arrow beside **Run** lists your other commands. Links in the
output open in your browser, and file names open in your editor.

If a command fails, Mythra shows what went wrong. Press **Ask the agent to fix it** to hand it the error.

Agents can start your app too, and change what **Run** starts. They ask you first, unless they have
**Full access**.

## Use the terminal

Press the **Terminal** button at the top, or `` Ctrl+` ``, to type commands yourself. It opens in the thread's
copy of the project. **New terminal** opens another one beside it.

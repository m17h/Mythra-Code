# Run your app

Start your project with one button, right from a thread, to try what the agent made.

## Set it up once

1. Open a thread in the project, press the arrow beside **Run**, and choose **Set the Run command…**.
2. Type the command that starts your app, such as `npm run dev`. Don't know it? Press **Find run command**.
   Mythra looks through the project and suggests one. Press **Use this** if it looks right.
3. If something has to happen first, such as `npm install`, put it under **Before each run**.
4. Press **Save**.

Commands run only in projects you trust. You can say so in the project's **Checks & Run** settings, with
**Trust this project to run its commands**.

## Run it

| Button | Keys | What it does |
| --- | --- | --- |
| **Run** | `F5` | Starts your app, or restarts it. |
| **Stop** | `Shift+F5` | Stops it. |
| **Show output** | `Ctrl+J` | Shows what your app prints. |

It runs the thread's own copy of the project, so you see that agent's work, not your other files. If your app
opens a web page, choose **Open** with its address in the menu beside **Run**. Links in the output open in
your browser, and file names open in your editor.

Agents can start your app too, to check their work. They ask you first, unless they have **Full access**.

## Use the terminal

Press the **Terminal** button at the top, or `` Ctrl+` ``, to type commands yourself. It opens in the thread's
copy of the project. **New terminal** opens another one beside it.

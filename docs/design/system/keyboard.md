# Keyboard

Every shortcut in the app. Ctrl on Windows is ⌘ on macOS, and Alt is ⌥, but for [a few](#on-a-mac). Settings › Keyboard lists the
same table. Keycaps in tooltips and menus come from this table; nothing else invents a shortcut.

## Global

| Keys | Does |
| --- | --- |
| Ctrl+K | the palette: threads, what was said in them ([screens.md › Search](screens.md#search-ctrlk)), agents at work, projects, actions, each with its keys |
| Ctrl+N | new thread, in the project you chose last (or a chat, if that was last), ready to type; already on New thread, focus goes to the composer |
| Ctrl+1 | the Inbox |
| Ctrl+B | show or hide the sidebar (a peek in a narrow window) |
| Ctrl+Shift+A | show or hide the Agents panel |
| Ctrl+J | show or hide the Run and Terminal drawer, on the tab you used last |
| Ctrl+` | open the drawer on a terminal |
| Ctrl+, | Settings |
| F5 | Run (Restart while running) |
| Shift+F5 | stop the run |
| Ctrl+. | stop the agent of the thread on screen (in a sub-agent's thread, that agent only) |
| Ctrl+Enter | allow once: the request in front of you. On a question: the next one, or send the answers. In the composer with text: steer now instead |
| Ctrl+Shift+F | with text selected in an agent's reply: quote it in your next message. Esc puts the Feedback button away and keeps the selection |
| Ctrl+Backspace | deny the request in front of you, or skip its questions (not while typing in a field) |
| 1 to 9 | on a question in front of you: pick that option (not while typing in a field) |
| Enter | in a question's options or text: the next one, or send. Shift+Enter is a new line |
| Esc | close the top thing: a tooltip, menu, sheet, dialog, the palette, a layer, the peeked sidebar. **In a sub-agent's thread, go back** (with a draft, the first Esc only leaves the field). Esc never stops anything |
| Alt+← / Alt+→ | back / forward through the places you've been |
| Ctrl+Space | dictate into the composer on screen: hold to talk and let go to transcribe, or tap to start and tap again to finish. Settings can change the key (`voice.pushToTalkKey`) |

A held key never answers two requests: Ctrl+Enter and Ctrl+Backspace ignore key repeat, so the next
request has to be read first. Nor do two quick presses: a request answers a key only after it has been
in front for half a second, so the one that moves up when the first is answered waits, as in the Inbox.
This holds for the thread's cards and for Ctrl+Enter in an empty composer.

## On a Mac

Where ⌘ or ⌥ would land on a key that belongs to macOS or to a text field, the Mac has another
(`ON_MAC` in `apps/web/src/ui/keys.ts`):

| Windows | Mac | Why |
| --- | --- | --- |
| F5, Shift+F5 | ⌘R, ⇧⌘R | on a laptop F5 is dictation |
| Alt+←, Alt+→ | ⌘[, ⌘] | ⌥← moves the caret by a word |
| Ctrl+` | ⌃` | ⌘` goes to the app's next window |
| Ctrl+Space | ⌃Space | ⌘Space is Spotlight |

The menu bar has ⌘Q, ⌘W, ⌘M, ⌘H and the editing keys, and none of this page's.

## Composer

| Keys | Does |
| --- | --- |
| Enter | send; while the agent works, queue |
| Shift+Enter | new line |
| Ctrl+Enter | with text: steer now (into the running turn); empty: allow the request in front of you |
| Esc | while dictating: cancel and discard the audio (while transcribing: drop the transcript). Otherwise, in a sub-agent's thread: leave the field (keeps the draft), then go back |
| @ | at the start of a word: open the file picker; what follows filters it |
| ↓ / ↑ (file picker) | move |
| Enter, Tab (file picker) | put the active file in the message as a mention, instead of sending; with no file to pick, as usual |
| Esc (file picker) | close the picker and keep the text; it stays closed for that word |

## Inbox

The whole page works from the keyboard. These act on the selected item, and never from a text field or a
terminal, nor while a menu or a dialog is open over the page. The same actions are on the item's ⋯ and in
Ctrl+K, each with its key.

| Keys | Does |
| --- | --- |
| J / K, ↓ / ↑ | next or previous item, the heads of folded sections too (the selected request opens in place) |
| Home / End | first or last item |
| → / ← | on a folded section's head: unfold it, then go into it / fold it. ← on a row in it goes back to its head |
| Enter | open its Receipt when that's what waits, or else its thread. On a task with several attempts: all of them side by side. On a head: unfold or fold it |
| T | open its thread |
| R | open its Receipt |
| Ctrl+Enter | allow once. On held results: deliver them. On a message a restart held back: send it |
| Ctrl+Backspace | deny. On held results: dismiss them. On a message a restart held back: don't send it |
| L | land a kept attempt (it asks how first) |
| E | archive the thread, with Undo |
| P | pin on top, or unpin. An attempt takes its whole task along, and so does moving it |
| Alt+↑ / Alt+↓ | move up or down in its section |
| ? | show these shortcuts |

When a request is answered, the next one opens in its place. An item the page selected by itself takes no answer
for half a second, by key or by click, so a second quick press isn't for it. One the user goes to takes an answer
at once. A message that may have reached the agent already takes no key at all, because sending it again could
repeat its work.

In Ctrl+K, Allow and Deny are for the request that was selected when it opened, and never the first row, so
Enter by reflex allows nothing.

## Lists and panels

| Where | Keys | Does |
| --- | --- | --- |
| Agents panel | ↓ / ↑, J / K | move between agents (the panel is one Tab stop) |
| Agents panel | Enter | open that agent's thread |
| Plan | ↓ / ↑, Home / End | move in the column (each column is one Tab stop) |
| Plan: To do | Space or Enter | pick the item, or let it go |
| Plan: With agents, Done | Enter | open the item's thread; fold or unfold a heading |
| Plan | Ctrl+Enter | send the picked items |
| Receipt: a diff's line numbers | ↓ / ↑, Home / End | move (one file's numbers are one Tab stop) |
| Receipt: a diff's line numbers | Shift+↓ / ↑ | pick several lines; Esc lets them go |
| Receipt: a diff's line numbers | Enter or Space | write a finding on the line, or on the picked ones |
| Receipt: a finding being written | Ctrl+Enter | add it |
| Receipt: a finding being written | Esc | leave the field and keep what's typed; with nothing typed, drop it |
| Sidebar, any list | ↓ / ↑, Home / End, Enter | move, jump, open |
| Sidebar in edit mode | ↓ / ↑, Home / End, Space or Enter, Esc | move, jump, pick or unpick the row, leave edit mode (Select all, Cancel and Remove N are their own Tab stops) |
| Palette | ↓ / ↑, Enter | move through every section, run the item (a message opens its thread there) |
| Palette | Ctrl+Enter | the item's second action (the footer says which) |
| Drawer tabs, section lists | ← / → (↑ / ↓ vertical), Home / End | move and select |
| Drawer tab | Delete, middle-click | close a terminal tab |
| Resize handle (focused) | ↑ / ↓ or ← / → | resize by 16 px |

## Menus, pickers, dialogs

| Keys | Does |
| --- | --- |
| Enter, Space, ↓ on the opener | open |
| ↓ / ↑, Home / End | move |
| a letter | jump to the next item starting with it |
| Enter, Space | choose |
| ← / → | move within an inline segmented row (effort) |
| Esc, Tab | close; focus returns to the opener. Resizing the window closes it too |
| letters, Enter (model picker) | search every provider's models, from anywhere in it; Enter in the field picks the first result |
| ↓ / ↑, Home / End (model picker) | move in the list or the rail; ↓ from the search field enters the list, ↑ from the first row goes back |
| ← / → (model picker) | cross between the rail, a model and its star; Enter or Space on the star stars it |
| Alt+↑ / Alt+↓ (model picker, on a favorite) | move it up or down; the first is the default for new threads |
| Shift+F10, menu key (model picker, on an effort) | make it the default effort for new threads |
| Tab, Esc (model picker) | move between the rail, the field, the list and the effort; close |
| Tab (dialog) | trapped inside; Esc cancels; Enter activates the focused button only. The global shortcuts and dictation do nothing under it |

## First run and tour

| Keys | Does |
| --- | --- |
| Any key, while the welcome scene plays | nothing: it can't be skipped. The keys below work once it has settled |
| Enter | the step's main button, unless focus is on another control |
| Esc | leave a text field; else finish later (or close, when it was opened again) |
| ← / →, ↑ / ↓ (tour) | the stop before or after |

The app's own shortcuts wait while it's open.

## Rules for new shortcuts

- A shortcut is added to this table first, then to Settings › Keyboard and the palette.
- Don't take a key the OS, WebView2 or a text field owns (Ctrl+C/V/X/Z/A, Ctrl+←/→, Alt+F4).
- Single-letter keys (J/K, and the Inbox's) only where no text field has focus.
- Every shortcut also has a visible control or palette entry; keys are never the only way.

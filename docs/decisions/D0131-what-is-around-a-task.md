# D0131: The pop-up's guess also looks at the screen, the picture and the time

Date: 2026-12-22. Status: active. Adds to [D0099](D0099-rest-of-still-water.md) and [D0107](D0107-the-workspace-of-a-task.md).

## Why
The owner: "I'd love to make the session matching even better. Could you possibly take some context from, for example, the image snippet I take … and also from the things I write? … maybe even seeing which apps I have open on the screen I'm using it on, what I'm doing, the time proximity."

The guess at where a task goes ("↳ Continue <session>", "↳ Switch to <workspace>") read only the typed words. A task often says little ("also fix this") while the person's screen, the picture they put in it and the session that ended a minute ago say a lot.

## Decision
It still only offers, never takes by itself, and a wrong offer is still worse than none. Four more signals feed the same two matchers (`continue.js`, `whereabouts.js`), through `around.js`:

- **The windows on screen.** As the hotkey opens the pop-up, the shell reads the titles of the windows on screen, the front one first (Electron's `desktopCapturer`, `types: ["window"]`, no thumbnails; about 60 ms on a Mac). The page asks for them with `cleatPopup.seen()`. They stay in the page: nothing sends them anywhere. The shell reads them only where it already may: on a Mac with the Screen Recording the snip needs already allowed (it never asks for it for this), on Windows, and on Linux under X11, not under Wayland, whose portal would ask. The app's name at the end of a title ("— Visual Studio Code") is dropped.
  - **The front window's folder** is a workspace when the title holds its path, its path from home (`~/projects/cleat`), or its folder's name as a word of its own of five letters or more (so "web" in a page title doesn't count). A path decides over a name, and the deepest folder over one that holds it; a workspace that holds another is never told by its name alone; otherwise only one may match. That counts like two telling words for "Switch to": it is offered unless the typed words say the chosen workspace.
  - **The front window's words** help a session match (half a typed word) but never make one plain, nor count as the second word a typed title word needs. They count for a session only when the window is in this workspace's folder or in none.
- **The picture.** A picture pasted into the pop-up, or a snip once its selection has been still for 300 ms, goes to `POST /api/images/read`. A small model (Haiku, through `plugin-agent.ts` as session names do: no tools, no settings, no transcript) answers with up to 40 telling words in it: project, file and page names, headings, errors. The runner reads one picture at a time: one still waiting when a newer one comes is passed over (a snip redrawn, a second paste), and the snip reads only a selection that is still there. It keeps the newest 40 answers in memory. Only the pictures still in the task count. Those words count for 0.7 of a typed word for a session, and 0.5 for a workspace. Two words of a session's title in the picture are a plain match by themselves. An offer the picture made is held while it stays plain, not merely because the picture is there. In the snip, ⌘K's picker opens on that session instead of the one the dock was last left on.
- **The time.** A session that was at work just now counts up to 1.5 times as much, the bonus fading over half an hour. The session the dock was last left on counts 1.25 times. A task that goes on ("Also make it blue") with no word that points at any session goes on with the one session at work in the last 15 minutes in this workspace. When there are two or more, it is the one the dock was last left on, else none; and none when the words match any other session at all.

## Not chosen
- **Asking the model where the task goes**, with the titles and the screen: a call per keystroke, slow for a row that comes as one types, and the screen's titles would leave the machine. The model only says what a picture shows, once per picture, while the person types; the deciding stays local and can be tested.
- **Reading other apps' window titles another way** (AppleScript with Accessibility, or a browser's tabs): each asks for a permission of its own. `desktopCapturer` needs only what the snip already has.
- **OCR on the machine:** macOS's Vision has no way in from TypeScript without a native helper (AGENTS.md: no other languages).
- **Opening the pop-up on the front window's workspace:** the pill would change from what the person last picked without a word from them. It is offered instead.

## Costs
- A pasted picture or a snip is sent to Claude's small model as soon as it is there, even if the task is never sent. It goes to the same place the task would, but sooner.
- A Haiku call takes about 6 s with the SDK's start. Until it answers, the typed words and the windows decide alone.

# D0088: Settings is a state of the dock's island

Date: 2026-12-17. Status: active. Task T-0035. Carries out D0084 for Settings, as D0085 did for the first run. Replaces the Settings window (D0018, D0021) and its page `settings.html`, and the sign-in dialog of D0077 and D0082.

## Context
Settings was a window of its own, 720x640, on `/assets/settings.html`: the last detached window D0084 calls a bug in the design. The dock's window is fixed in size (D0010), takes the mouse only where the page says the island is, and already grew into the first run (D0085) by telling the shell the size of what it shows.

## Decision
- **A sixth state, `settings`** (`DOCK_SIZES.settings`, 580x640 at most, never more than the dock's window: `settingsMost`). Its markup is a layer of `dock.html`; `settings.js` is now `settingsPanel(doc, layer, …)`, which the dock calls, with the same `settings-model.js`, `settings-accounts.js` and `settings-plugins.js` as before. It shares the dock's WebSocket (`onMessage`, `offline`) and loads its data the first time it opens.
- **Section pills, one section at a time.** The head is a row of pills (Accounts, General, Agents, Workspaces, Keys, Plugins, Notch, About; `SETTINGS_SECTIONS` in `dock-state.js`, each with its width) and a close button. A pill springs the island to that section's measured size (`--ease-bouncy`, the width `--lag` later) and its rows come in on `--ease-gentle` out of `--blur-in`. Long sections scroll inside the island. "Saved" sits in the lower corner, so the pills keep the head.
- **The page says the size, as in the first run.** `setState("settings", false, { width, height })`; the shell takes the mouse there only (`settingsSize`, `toldSize`). While a select's list is open the page says the state's whole rectangle, since the list may hang past the island.
- **The shell has no Settings window.** The tray's Settings…, any link to `/settings` or `/assets/settings.html` (followed or in a new window) and the chat's gear open it in the island: `onSettings(section | null)` on channel `cleat-dock:settings`. With the dock turned off, the dock's window is loaded for Settings alone and closed a second after the page leaves "settings"; turning the dock off from inside Settings keeps it until Settings is put away.
- **It stays until put away.** The close button, Esc (one that a field doesn't take) and the shell's away gather it into the notch; the pointer leaving does not. It takes the keyboard, as open and first do. Nothing peeks over it.
- **Sign-ins in their row.** `loginInline` (D0085) with a new `own` option draws a sign-in under its row's line: the status sentence, the plugin's question or choices, the code box, the error and Try again. The row's button is Cancel while it runs. `loginDialog` is gone.
- **The notch's ink in both themes**: the layer is in the dock's `.dark` scope on `--notch`. Under Reduce Motion nothing springs or fades.
- **`/settings` is the dock's page** in a browser, which opens into Settings there, as `/welcome` does for the first run.

## Why not
- **Every section stacked in one scrolling panel**: the island would be at its tallest all the time, and the person would be back to a page; one section at a time is the calm of D0084.
- **Keeping a window for the dock-off case**: two Settings to keep in step, and the window D0084 removes. Loading the dock's window for a while costs nothing the person sees.
- **A separate WebSocket for Settings**: the dock's one already carries every message it needs.
- **The status in the head**: with eight pills it pushed the close button out at the narrowest section.

# D0090: The island steps aside while a sign-in is in the browser

Date: 2026-12-18. Status: active. Builds on D0077 (sign-ins in the runner, the page opens the link), D0085 (the first run in the island) and D0088 (Settings in the island).

## Context
Linking a Google account from Settings → Accounts opens Google's consent page in the browser, but Settings (up to 580x640) or the first run's step (up to 460x480) stayed open at the top of the screen, over the page the person had to read and click: the browser's tab strip, its address bar and the top of the consent screen. The owner asked for the notch to get out of the way during a sign-in and come back when it is over.

## Decision
- **The signal is the sign-in's own state**, already on the dock's socket (`{ type: "login" }`): `asideMove(login)` in `dock-state.js` says "browser" while it runs with a `url` and no `question`, "ask" for a question, "done", or "ended" (failed, cancelled, the runner's 15-minute time-out). No new route, message or shell channel: the dock page is the one place that both sees every sign-in and owns the island's shape.
- **Aside is idle.** 700 ms after the row says "Finish in your browser" (`ASIDE_DELAY_MS`, so the sentence is read), the island gathers into the notch from "first" or "settings" (`stepAside` in `dock.js`). The pill says "Signing in" with the running dot, "Paste code" while Claude Code waits for the code its page shows; a session that needs the person keeps "needs you".
- **A click brings it back, the pointer passing does not.** The browser's tabs sit right under the notch, so hover opening the step again would undo the point. A click on the pill comes back on the step or section it was on (to paste the code, or Cancel); that is the person asking, so it may take the keyboard.
- **By itself only when it's welcome.** It comes back on "done" (the person just finished and looks up for the result) and on "ask" (only the island can answer). A sign-in that failed or was cancelled, timed out, or lost its runner (the socket closed; 16 minutes with no message, `ASIDE_MAX_MS`) doesn't spring open over whatever the person is doing now: the pill turns to "Not signed in" in the failure's colour until they click or point at it, which brings back the row with Try again.
- **Once per sign-in.** Brought back by hand mid-sign-in, the island doesn't step aside again for the same one. Coming back by itself happens only from the pill or a peek: a dock or chat the person opened meanwhile is theirs.
- **Only in the shell with the dock on.** In a browser tab (`/settings`, `/welcome`) the sign-in page is another tab. With the dock off the window is loaded for Settings alone and the shell closes it a second after the page leaves "settings" (D0088), which would end the page mid-sign-in: there Settings stays as it was.

## Why not
- **A new shell channel or a "signing in" state**: the shell would only learn what the page already knows, and a seventh state would need its own rectangle, mouse and keyboard rules for what is the idle pill with other words.
- **Shrinking Settings to a small strip instead of gathering it**: still in front of the tab strip, and a second shape to design for every section.
- **Stepping aside from loginInline's `open()`**: that misses Codex (it opens its own browser, `open` false) and would tie the island's shape to each row's code.
- **Coming back on every end**: a time-out 15 minutes later would open a panel over unrelated work.

# D0085: The first run is a state of the dock's island

Date: 2026-12-17. Status: active (D0091 adds a Plugins step). Task T-0033. Carries out D0084 for the first run (direction A of the onboarding canvas). Replaces the window, its page and its four numbered steps of D0079 and D0082; D0079's mark, `GET /api/welcome` and `POST /api/welcome/done` stay.

## Context
The first run was a window of its own (`/welcome`, D0079), which D0084 calls a bug in the design. It had to move into the dock's window, which never changes size (D0010), takes the mouse only on the island's rectangle for the state the page reported, and is open only while the person is on it. A first run stays for minutes, often while the person is in the browser signing in.

## Decision
- **A fifth state, `first`** (`DOCK_SIZES.first`, 460x480, the open dock's rectangle, so the window is no larger). The steps are sections of `dock.html`, driven by `dock-first.js`, their logic in `welcome-model.js`. Each is laid out at its own width (`FIRST_WIDTHS`) and measured; the island springs to it (`--ease-bouncy`, the width `--lag` later) and the content follows on `--ease-gentle` out of `--blur-in`.
- **The page says the step's size with the state**, `setState("first", false, { width, height })`. The shell takes the mouse there only (`firstSize` refuses anything larger than the state's rectangle), so a small step doesn't block the browser's tabs below it. Another size of the same state never takes the keyboard: the person may be typing in the browser.
- **The shell offers, the page asks.** Once its page is up, the shell calls `onFirstRun` (once per start; again when the page it was showing on loads anew; never in the self-test), and the page asks `GET /api/welcome`. With the dock turned off nothing opens: Settings has every step.
- **It waits; it doesn't nag or trap.** It isn't closed by the pointer leaving or another window. Esc, or the pop-up opening, puts it back into the notch, and the notch opens on it again, on the same step. Sign in has Later, Accounts has Skip.
- **Try it ends it.** The pop-up opening from the Shortcut step is what the step asked for: the mark is taken away as Done would.
- **Only signed out**: on a config that isn't new, with the agent signed out, the island shows Sign in alone, without dots, then gathers back. A login that couldn't be checked (D0073) doesn't open it.
- **Sign-ins are drawn in their row** (`loginInline` in `login-dialog.js`): the question, the code box and the error under the row's line. Settings keeps its dialog until it moves into the island too (it did: [D0088](D0088-settings-in-the-island.md)).
- **"Signed in · Claude Max"**: `AgentStatus` has `plan`, from `claude auth status` (`subscriptionType`) or Codex's "Logged in using ChatGPT"; left out when the agent doesn't say.
- **`/welcome` is the dock's page**, which opens into the first run there: the address `cleat setup` gives where there is no shell. With no OS picker, Workspaces has a path field in its place.
- **Dock tabs (the plugins' switches) are no step**: Settings has them. (Amended by [D0091](D0091-plugins-in-the-first-run.md): a Plugins step offers them.)

## Why not
- **The `open` state with other content**: its rules (it closes when the pointer leaves, the reply box has the keyboard, the sessions' keys) are all wrong here.
- **The whole 460x480 taking the mouse**, as open does: fine for seconds, not for a sign-in in the browser under it.
- **The shell asking the runner**: the page needs the same answer for the folders anyway.
- **Dots that don't touch layout**: the current one widens by its `width`, the one exception to "only the clip moves": four dots of 4px, out of the flow.

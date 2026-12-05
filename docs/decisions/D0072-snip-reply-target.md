# D0072: The snip can reply to a session that exists

Date: 2026-12-05. Status: active. Extends D0014 (the snip), D0040 (command keys) and D0046 (every key written once).

## Context
The owner snips part of the screen to comment on a product an agent is building: "this button is misaligned", with the area. That session already exists, and the snip could only start a new one (`POST /api/sessions`). The runner already takes a picture on a reply (`POST /api/sessions/:id/messages` with `imagePath`, the same rule as a start), so this is the snip page's change alone: no runner or contract change.

## Decision
- **A target.** The snip's prompt box sends to a target: a new task in the workspace (what it always did, and still the default every time a snip opens), or a reply to a session.
- **⌘K (Ctrl+K off a Mac)** turns it to a reply. The page asks `GET /api/sessions` (the unarchived ones) and offers the session the dock was last left on (`localStorage` `cleat.dock.session`, the same origin as the dock), else the newest. A picker opens over the task with that session first and highlighted, then the rest newest first, and a find field that narrows them as the dock's switch does (every word, in the title or the workspace). Up and Down move, Enter or a click takes a row, Esc goes back to the box keeping the offered one. ⌘K again, or a click on the chip, goes back to a new task. ⌘K is the dock's and the chat's key for finding a session, so it means the same thing here; it is read by the physical key, and Option is never used (D0040).
- **In reply mode** the chip is the session's agent glyph and title. The agent switch goes, and Tab, ⌘1..9 and Alt+A do nothing: a reply goes to the session's own agent, in its own workspace.
- **Enter** crops as before and posts `{ prompt, imagePath }` to the session's messages. On success the overlays close and the page sets `cleat.dock.session` to that session, so the dock (and the chat in it) opens on it next.
- **Refusals** keep the task in the box. A 409 while a turn runs or an approval is open shows the runner's words. The 409 for a session open in a terminal says so and offers Send anyway, which sends again with `force: true`, as the chat's reply does. A failed send never crops the same selection twice.
- **The hint line.** The snip's box is narrow: its line is now ⌘K reply, Enter start, Esc close. The agent's key, Alt+A, is left out of it: the agent switch beside the workspace names it in its tooltip. In reply mode the line is ⌘K new task, Enter send, and the chip has no keycap of its own, so a long title has room.
- The rules without the DOM are `src/web/snip-target.js`, tested in `test/web/snip-target.test.ts`; `test/web/snip-ui.ts` drives the whole flow in headless Chromium.

## Alternatives
- **A reply by default when a session is running or was just used.** The snip is mostly for new work, and a default that changes with state sends a comment to the wrong place. A new task stays the default.
- **⌘K straight to the offered session, without the picker.** Faster for the common case, but there would be no key left to pick another session (the same key has to go back to a new task). With the picker open on the offered session, Enter takes it: one more key.
- **Queueing the reply for a running session**, as the dock and the chat do (D0066). The queue lives in those pages; the overlay closes. Left for later.

## Risk
- A person who presses ⌘K and types the task straight away types it into the find field. The rows then say "No session matches that.", and Esc gives the box back with nothing sent.
- The session offered is the dock's, so after a snip that replied, the dock opens on that session. A peek that came in since outranks it, as it always has.

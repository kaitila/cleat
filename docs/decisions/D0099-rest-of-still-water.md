# D0099: The rest of Still water, and the notch opens into the theme

Date: 2026-12-19. Status: active. Changes parts of [D0093](D0093-still-water-in-the-app.md), [D0095](D0095-light-below-the-notch.md) and [D0097](D0097-the-strip-is-cleats.md).

## Why
D0093 left a few things of the brand page's slides out. The owner, shown the list: "implement all of those that are still missing". And on D0095, where the open island kept a black strip at its top: the notch "should always be pure black" at work, and opened "it should gradually fade into the color so that, for light mode, you don't have that full black strip at the top".

## Decision
- **"↳ Continue <session>" under the task** (slide 11). When a task plainly goes on from a session of the workspace, the pop-up offers it in a row. ⌘K or a click takes it, and Enter then sends the task there as a reply; ⌘K again goes back. **Never by itself:** untouched, Enter starts a new task. Taken, it stays the target until the person lets it go or picks another workspace, also when a send is refused.
- **What is a plain match** (`continue.js`): a word of the session's title is in the task, and either a second word of its title or of what came of it is too, or the task begins as one that goes on ("Also …"). Words many sessions share count for less, and two sessions that match alike are no match. Only sessions that are at rest, as one at work takes no message. The row opens and closes as one movement, with what is under it gliding: the window takes its new size at once when it opens, unseen, and gives it back only when the row has closed. Worked out in the page from the words: no model, and nothing is asked of the runner before something is typed.
- **"Open PR #117" beside the steps** (slide 12), when a finished turn's outcome links to exactly one pull request on github.com. With several, or none, there is no button: which one is meant would be a guess.
- **The workspaces are pills over the field, side by side, each with its key** (⌘1 to ⌘9; Ctrl+1 to Ctrl+9 elsewhere). The chosen one is the ink pill of slide 11, the others a hairline, and a click picks one. The slide has the one pill alone, and first so had the app, its list behind a click: nothing said how to switch. Those without room on the line, or without their folder, are behind "2 more", which opens the list with the paths; the chosen one is always on the line. One workspace alone has no key. The agent stays a word under the field. The pop-up opens 122 tall.
- **"3 files changed"** (slide 5) is a finished session's line once its outcome has been seen. Counted from the whole turn: a list that only read a turn's end says nothing.
- **"Tying up"** is the sixth sea word again (slide 4).
- **A stopped session has a fog ring** (slide 5), smaller and thinner than the sand ring of one that needs you, so the two differ by more than colour.
- **The notch is pure black at rest, at work and in a peek, in both themes. Opened, all of the island fades into the theme's sheet**, its top line too, in light and in dark (`.surface::before`). It fades back to black before the shape is small. The mark, the name and the controls in the strip over the chat ([D0097](D0097-the-strip-is-cleats.md)) stay, in the theme's colours.

## Not taken
- **The sea dot for a running session** (slide 5). Slides 10, 12 and 13 give the same dot to a session that has finished and isn't seen yet: with both, at work and finished would look alike.
- **The 3D art** (slides 14 to 16) in the app: no slide shows it there.

## Consequences
- On a Mac the hardware's own notch is seen as black in the light sheet while the island is open. D0095 kept the strip to hide that; the strip was worse.

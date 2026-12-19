# D0111: A turn doesn't list the files it changed

Date: 2026-12-19. Status: active. Changes a part of D0093.

## Context
Under each finished turn, the sheet in the chat and in the dock listed "Changed": every file the turn edited, with its lines added and removed. The owner said it doesn't need to say what it changed. A long turn gave a long list of paths, often scratch files outside the workspace, between what came of it and the steps.

## Decision
- **The sheet has no "Changed" part**, in the chat view (`turn-sheet.js`) or the dock (`dock-sheet.js`). A turn is what was asked, what came of it, and its steps behind one line. Every edit is still among the steps.
- **A list row still says "3 files changed"** when a turn ended without a word (`states.js`), as before: that is its one line, not a list.

## Alternatives
- **Only the workspace's files, or the first few.** Still a list nobody asked for.
- **Behind its own link.** The steps already hold every edit.

## Risk
- Someone who glanced at the list to see what a turn touched now opens the steps.

# D0101: On a Mac the pop-up opens on the Space the person is on

Date: 2026-12-19. Status: active. Extends D0023 (the native shell).

## Context
The owner, on a Mac with several Spaces: the hotkey slid the screen to the Space the pop-up had been on before, away from the one they were on. The shell keeps the pop-up's window between openings, and macOS keeps a window on the Space it was first shown on, so showing it again goes there.

## Decision
- **The pop-up's window is on every Space**, beside full-screen apps too (`setVisibleOnAllWorkspaces`), as the dock's is. It is hidden as soon as it loses the keyboard, so it is only ever seen where it was opened. The process type is left as it is (`skipTransformProcessType`): the shell is out of the Dock from its start, and changing the type blinks its windows.
- **It is a non-activating panel** (`popupWindowType`, `shell/src/os.ts`). Making the shell the active app can itself move the screen to a Space with one of its windows. The app the person was in also stays the active one.
- The snip keeps its ordinary windows: they are made anew each time, so none stays behind on a Space.
- The shell's self-test checks it on a Mac (`popupOnEverySpace`).

## Alternatives
- **A new window for each opening.** It would open on the current Space, but a task not yet started is kept in the hidden window's page, and would be lost or have to be moved.
- **AppKit's `moveToActiveSpace`.** The closest fit, but Electron doesn't offer it.

## Risk
- Sliding to another Space while the pop-up is open takes it along, until it loses the keyboard.

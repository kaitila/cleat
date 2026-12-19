# D0107: A dock on every display, and a chat that can stay open

Date: 2026-12-19. Status: active. Changes a part of D0010, D0035, D0037 and D0042.

## Context
The owner uses several monitors and asked for the notch on all of them, each opening on its own. They also asked for a choice: whether the open chat closes when they click elsewhere, with today's behaviour (it closes) as the default.

## Decision
- **One dock per display.** Each has its own window, page, state, notch and chat size (`Dock` in `shell/src/main.ts`). The cursor is checked against each island alone, so hovering one opens only that one. One osascript call measures every screen, and a display finds its own by its place and width.
- **A hotkey or the tray means one dock** (`pickDock`): one already showing what was asked for, else the one on the display under the cursor. The chat's hotkey therefore closes a chat left open on another display. A link in a dock's page opens in that dock.
- **The first run is the primary display's**, once.
- **News peeks on every display.** The person may be looking at any of them.
- **An unplugged display's dock is hidden, not closed.** A draft or a queued reply lives in its page. The next display that comes takes that window over, since a monitor plugged in again can have a new id.
- **`shell.chatStaysOpen`**, off by default: "Keep the chat open when you click elsewhere" in Settings, General. On, the chat ignores a press beside it and losing the keyboard. Esc, its button and its hotkey put it away, and so does the pop-up on the same display. The small dock still closes when the pointer leaves.

## Alternatives
- **One window that follows the cursor's display.** Cheaper, but the notch would not be on all of them, and work shown on one would vanish as the pointer left.
- **One page drawn in several windows.** Electron can't; each window has its own page.
- **Closing an unplugged display's window.** It would lose what was typed there.

## Risk
- Each display costs one more page, with the chat's frame in it.
- What is typed in one display's dock is not in another's.
- Seen on a Mac with its own screen and a virtual second one (the self-test, which checks every display there is). Nobody has seen it on Windows with displays of different scales, or on Linux.

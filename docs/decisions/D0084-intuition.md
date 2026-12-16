# D0084: Intuition: an island, and nothing beside it

Date: 2026-12-16. Status: active. Supersedes D0028's glass everywhere it is still used, and D0082's plain pages as the end state for Settings and the welcome window (they move into the island, below).

## Context
Intuition was the working name of this app, and it is still what it has to feel like. The owner, after trying the plain-page Settings of D0082: the UI looked generated ("the gradient background etc."), the first run was a detached window that didn't feel like the app, and the pop-up showed a second, lighter frame behind its card. The parts of Cleat that already feel right are the island (the dock that grows out of the notch, D0035) and the landing page that draws it: one black shape that changes size on a spring, with its content coming into focus once it has settled.

## Decision: the philosophy
- **Island-centred.** Everything Cleat shows is the island or grows out of it. No detached windows: the first run, Settings and the sign-in steps happen inside the island, as the dock and the chat already do. A window that floats free of the notch is a bug in this design.
- **Oceanic.** The island is a body in water: it swells, narrows and settles; it never slides in from a side or pops a modal over itself. Its ground is the notch's black; under it, solid light or dark, never a gradient, frosted glass or a backdrop of colour fields.
- **Calm.** One thing on screen at a time. A step, a question or a setting comes in, is answered, and the island takes the shape of the next. No stacks of cards, no captions in caps, no progress bars: a row of tiny dots in the island's band says where you are.
- **Fluid.** Change is morphing, not cutting: size on the bouncy spring (680 ms), height first and width a moment after; content fades in out of a 6 px blur on the gentle spring once the shape is near its size (D0028's motion tokens stay). Reduce Motion turns it all off.

## Decision: what follows from it
- **The pop-up has no OS material on macOS.** Vibrancy (`popover`) was drawn as a lighter rounded rectangle of its own behind the page, the second frame around the card. `windowMaterial` gives `none` on macOS; Windows 11 keeps acrylic until the pop-up becomes part of the island.
- **The first run is in the island** (direction A of the onboarding canvas, chosen 2026-12-16): Set up, Sign in, Workspaces, Accounts (only the accounts the installed plugins use), Shortcut, Done; tiny dots in the island show the stage; nothing else on screen.
- **Settings is in the island**: the same island, grown to a panel, its sections one at a time.
- **Typing `/` in a task or reply field** offers the session's slash commands (the SDK's `supportedCommands()`), filtered as you type, in the island's own list style.

## Why not
- **Plain pages (D0082)**: calmer than glass, but still a second window that doesn't belong to the island.
- **A centred card or a caption-style flow** (directions B and C): both fine on their own, neither is the island.

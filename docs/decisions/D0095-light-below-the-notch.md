# D0095: What opens below the notch follows the theme

Date: 2026-12-19. Changes a part of D0088 and D0093. The black strip is gone since [D0097](D0097-rest-of-still-water.md): opened, all of the island is the theme's sheet.

## Why
Everything that grows out of the notch was dark in every theme: the list, a session's sheet, Settings, the first run and the chat (D0042). As the app is nearly all there, choosing Light changed only the pop-up and the snip's box. The owner, choosing it: "light mode doesn't work, it's still dark".

## Decision
- **The notch is black in every theme**: at rest, its wings while something runs, a peek, and the strip level with it while the island is open. On a Mac that strip continues the hardware's own notch, so no light ground ever touches it.
- **Below the strip the theme's sheet** (`--island`): `--bg` in light, the notch's black in dark, where nothing changes. It is one element (`.surface::before`) that comes in while the shape grows and goes first when it closes: the island is black again before it is small.
- **`.dark` is on the parts that stay dark** (the pill, the peek, the strip's controls and tabs, the first run's mark and steps) and no longer on the dock's `<body>`. The chat in its frame takes the theme as any page does.
- An open island's edge is a hairline (`--island-edge`): ink in light, black in dark.

## Not chosen
- **A wholly light island.** A Mac's notch would stand in it as a black hole, and the island would have to change colour as it touches it.
- **A separate light or dark setting for the notch.** One theme is enough.

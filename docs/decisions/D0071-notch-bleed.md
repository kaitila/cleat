# D0071: The island reaches a little past AppKit's notch

Date: 2026-12-05. Status: active. Extends D0035 (the dock from the notch) and D0064 (wings beside the notch).

## Context
The owner: "the notch is just about under the size of the macbook notch, so when it's wide, you notice the small difference." The shell measures the notch from AppKit (`auxiliaryTopLeftArea`, `auxiliaryTopRightArea`, `safeAreaInsets.top`). Those are the menu bar's gap, and on a scaled display (a 13-inch MacBook Air's default 1470 points on a 2560-pixel panel) the cutout is a little larger than that gap. With nothing going on the island is the notch, black on black, and the shortfall can't be seen. Once the wings show, the hardware's edge sticks out below the island.

## Decision
`parseNotch` (`shell/src/os.ts`) grows the measured notch by `NOTCH_BLEED` (2 points) on each side and below, after the check that it is a sensible notch. Everything that uses the notch (the island's sizes, its place, where it takes the mouse, `?notch=WxH`) uses the grown one. The stand-in notch on a display without one is not grown.

## Alternatives
- **Grow it only on scaled displays**: AppKit doesn't give the panel's own pixels, so the shell can't tell reliably.
- **Grow only the wide shapes**: the quiet idle island would then be smaller than the wings' band, and every size, rect and mouse check would need two notches.

## Risk
- On a display where AppKit's numbers match the cutout exactly, the island shows a black edge up to 2 points wide around the notch. That reads as part of the notch.

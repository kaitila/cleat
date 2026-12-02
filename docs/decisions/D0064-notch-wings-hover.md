# D0064: The notch's wings are part of the handle while they show

Date: 2026-12-02. Status: active. Changes D0035's idle handle; keeps D0060's sides.

## Context
On a Mac with a notch, the idle pill shows a wing each side of the notch (76 pixels, `NOTCH_WING`) while something is going on: a dot on the left, words on the right. The shell took the mouse on the notch alone, so the wings let every pointer through to the menu bar. On 2026-12-02 the owner reported that with a task running, hovering did nothing until the pointer reached the notch itself: the pill he could see was wider than what answered to it.

## Decision
- **While the wings show, the shell takes the mouse on the notch and both wings**: the idle rectangle is `dockSizes(notch).idle`, the same as what is drawn. With nothing going on only the notch is drawn (black on black), and the notch alone stays the handle, so the menu bar beside it keeps its clicks.
- **The page tells the shell.** Only the page knows whether the pill is quiet, so `window.cleatDock.setState(state, wings)` takes a second argument, true when the idle pill shows its wings beside a notch (`showsWings` in `dock-state.js`). The preload passes it on as a boolean (`wings === true`), and the page sends it again when the wings come or go, not only on a change of state. `islandRect`, `islandDistance`, `takesMouse` and `watchMs` in `shell/src/dock.ts` and `islandRect` in `dock-state.js` take it as `wings`.
- **The page counts the wings as on the island** while they are drawn (`onIsland`: the notch, or what is drawn), and works out the side the pointer came from (D0060) against the same wider rectangle: in through the left wing is from the left, the right wing from the right, and up into either from below.
- **A click on a wing is the dock's** while they show, as a click on the notch is. What lies under a wing is hidden by it anyway.

## Alternatives
- **Always take the mouse on the wings in idle:** no change to the bridge, but with a quiet pill nothing is drawn there, and invisible strips of the menu bar would stop answering.
- **The shell works out the wings itself:** it would need the sessions' state, which only the page has.

## Risk
- An older page that sends no second argument gets the notch alone, as before.
- The menu bar's items under the wings can't be clicked while a task runs; they were hidden under black already.

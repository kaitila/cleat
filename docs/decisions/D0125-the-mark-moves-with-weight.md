# D0125: The mark moves with weight: generated keyframes, moves that hand over at rest, edges that stay soft

Date: 2026-12-21. Status: active.

## Context
Each of the living mark's moves was stepped 1ms at a time and the speed of every edge measured:
- **Speed jumps:** dives had 23 places where an edge's speed jumped (up to 280 units/s on a 120-unit mark), drop 27 (up to 304), buoy 4, and surface 1.
  - The dot stopped dead sideways while still falling, and came to rest and set off again inside its fall.
  - The ripples and drips were born at speed.
  - The site's mark (`site/mark.css`) copies the dive, so it had the same jumps.
- **Two causes:**
  - Hand-written segments ending on `ease-out` next to ones starting fast.
  - One `transform` per part, so the dot's x, y and squash had to stop together at every keyframe, and an arc could never be smooth at its top.
- **Snaps on a change of move:** a move changed mid-cycle jumped by up to 65 units in one frame (dives to surface), or the buoy's hole vanished in one frame. These happen in real use, as the chat strip and the working line change moves.
- **Edges:** the liquid edge's fixed steepness cut edges to about a tenth of a device pixel at the sizes the app draws (18px). A moving mark had stair-stepped edges, and a resting one antialiased edges. At rest the bar's edges sat on quarter pixels, so it looked soft.

## Decision
- **The moves are generated** (`src/web/ledge-motion.js`), as the springs are (`motion.js`).
  - Each move is a list of poses in time. Each segment gets the cubic-bezier that leaves a pose at the speed it came in with, chosen so no pose is overshot.
  - `bun src/web/ledge-motion.js` prints the blocks for `base.css` and `site/mark.css`. `test/web/ledge-motion.test.ts` fails when they differ, when any speed jumps, or when a pose is overshot.
  - The one jump allowed is the drop's hit on the ledge.
- **The dot's directions are split.** A `<g class="ledge-fly">` around the dot carries its sideways move and width, and the dot carries its fall and height. Parts move with `translate` and `scale`, leaving `transform` free; `site/lean.js` leans the dot through it.
- **A change of move waits for the dot's next rest** (`setMove`).
  - A once-only move is waited out to its end.
  - Surface joins a dive while the dot is under the ledge, so the colour changes out of sight.
  - Leaving the buoy plays `rise`: the ring's hole fills and the dot comes back over `--dur-rise` (600ms).
  - A mark out of sight changes at once.
  - A dives → buoy change can wait up to about 2.6s for the dot to rest, and buoy → dives up to about 3s. The working line's words change at once.
- **The buoy rests sunk**, as the brand deck draws it, not floating. This is also its picture under reduced motion.
- **The liquid edge's steepness follows the drawn size:** about 0.08 × the device-pixel width, kept between 2 and 30. Each part keeps its own colour over the merged shape, so the sand ring no longer smears brown into the ink ledge.
- **The bar sits on whole device pixels.** The viewBox is nudged by under half a device pixel after layout and when a move settles.
- **Tool icons:** `icon-turn` and `icon-look` are each split into two animations whose rests fall only at their own turning points.

## Consequences
- After: dives, buoy and surface have no speed jumps, and drop has only its hit. Changing moves mid-cycle moves an edge by at most about 4 units in a frame, which is ordinary motion.
- Not done:
  - The brand page's small marks share one filter across sizes, so their edge isn't scaled.
  - The site's own motion (the `.next` sink, the rail's hover, `brand/scroll.js`) is unchanged.
  - `icon-push` keeps its deliberate stop at the top.
  - At 13px the bar's bottom edge can't land on a whole pixel.

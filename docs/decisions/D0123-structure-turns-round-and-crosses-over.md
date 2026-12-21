# D0123: The dock's and the chat's structure turn round and cross over instead of cutting

Date: 2026-12-21. Status: active.

## Context
Measured frame by frame in real time (a per-frame sampler and a screencast, not stepped animations), the island's and the lists' motion cut where it should flow:
- Every structural fade went most of its way in one or two frames: `--ease` over 110–120ms moved opacity by more than a third in a single frame, 24 times in one close of the dock.
- A change of mind mid-way (the pointer back on the island while it closed) restarted the contents' keyframes from nothing, so the pill flashed to full and cut back.
- Rows jumped up to 50px when one arrived above them; the dock had no FLIP at all, and the chat sidebar's FLIP jumped when a glide was interrupted.
- A row's line, the pill's words and the peek's line swapped in one frame.
- Stepping between the list and a sheet left the island empty for a frame or two.

## Decision
- **Fades have their own curve and lengths:** `--ease-fade` (`cubic-bezier(0.35, 0, 0.25, 1)`), `--dur-fade-in` 220ms and `--dur-fade-out` 160ms, so no frame moves a fade by more than about a sixth of its way.
- **The island's layers are transitions with `@starting-style`, not keyframes**, so an interrupted change turns round from where it is. A layer that comes back while it leaves skips its entry delay (`data-turn`), and `show()` keeps one exit per layer, so an older exit can never hide a layer that came back.
- **Rows glide (FLIP) on `--ease-soft`**, the spring the island's clip follows the panel with, so the bottom row is never clipped mid-glide. An interrupted glide starts from where the row is seen. A removed row fades where it was; a new one rises once the others make room.
- **Cross-fades are staggered, not simultaneous:** the old words fade out over `--dur-out` from a non-interactive copy where they were (`src/web/gone.js`), and the new ones fade in after. Two lines or two views read over each other in a freeze frame; a short stagger never does. The pill's old words lie on the island, not the pill, as the pill changes width under them.
- **Stepping between the list and a sheet** keeps the old view where it was, inert and absolutely placed (the real element, not a clone, which would double what tests and screen readers find), fading and drifting the other way, while the new one comes in.

## Consequences
- Nothing runs at rest: each class and copy removes itself when its animation ends.
- Reduced motion: nothing travels; the fades stay.
- Not done: a state mark changing still grows the new mark in (`mark-in`) rather than crossing over; an interrupted spring restarts from rest at where it is, as CSS transitions carry no speed; a row's own height (a question opening in it) changes at once while the rows below glide.

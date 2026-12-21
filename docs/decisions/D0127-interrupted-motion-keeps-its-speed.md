# D0127: Interrupted motion keeps its speed

Date: 2026-12-21. Status: active. Refines D0123.

## Context
D0123 made interrupted motion start from where it was seen, but at rest: CSS transitions and the Web Animations API carry no velocity. Measured frame by frame, every interruption visibly stalled:
- **Dock rows:** a row re-targeted mid-glide fell from about 430px/s to 56px/s, and one went backwards for a frame. Even a render that changed no order restarted a glide from rest.
- **Chat sidebar:** a row fell from 458px/s to 48–139px/s.
- **The island's clip, the worst case:**
  - A turned transition held still for a frame. Chromium also shortened the reversed transition, so the height went `-1352, 0, +640` px/s: a dead stop and a jump.
  - The width's `--lag` held it still for three frames.

## Decision
- **The springs can start moving.** `motion.js`'s `position()`, `settleTime()` and `springCurve()` take a starting speed `v0`. At `v0 = 0` they give exactly the old curves, so the tokens in base.css don't change.
  - `setOff(spring, v0)` makes the `linear()` curve for an interruption at runtime, cached by `v0` rounded to 0.25 and kept within ±40.
- **The speed is read from what is drawn:** the slope of the running animation's easing at its current time. No state is kept, so it works for any `linear()` easing, including one made by an earlier interruption.
  - `glideFrom` (`gone.js`) projects that speed onto the new path for FLIP glides.
  - `keepSpeed()` does the same for CSS transitions. It gives the new CSSTransition the set-off curve through `effect.updateTiming()` and starts it at the last drawn frame.
- **The island stays a CSS transition.** Only the transition a change starts is re-timed, so the per-state springs and delays stay in dock.css and `transitionend` still fires. If an easing isn't a known spring, nothing is changed.
- **A property that was moving drops its delay; one that wasn't keeps its CSS timing**, so the droplet's down-then-out order still holds for a fresh change.

## Consequences
- **After:**
  - Rows going on: `571, 499, 420 | 347, 268, 200` px/s, the same slowdown as an uninterrupted glide.
  - Chat rows: `474, 402 | 417, 451`.
  - Island height turned round: `-1678, -1352, -469 | 463, 1106`, slowing through zero and turning.
- **It is physical:** a fast move into a near target goes a little past it, and a reversal swings past its start before turning. The at-rest springs' 1% rule describes the curves from rest, not these.
- **Reduced motion:** the tokens are plain `linear`, so no spring is recognised and nothing is set off.
- **Unchanged:**
  - The panel's turned transform travels at most 2%.
  - `follow.js` already carries its speed, and its `flip()` adds glides together.
  - A row still rising in shows one slow frame from its own rise.
  - A row's own height still changes at once.

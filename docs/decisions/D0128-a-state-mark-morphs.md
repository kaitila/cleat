# D0128: A state mark morphs from one state to the next

Date: 2026-12-21. Status: active.

## Context
A session's state mark (a fog dot, a sand ring, a sea dot, a rose pie, a fog ring; `setMark` in `pieces.js`) was replaced when its state changed: the old mark went in one frame and the new one grew in from nothing (`mark-in`). Measured in real time (a per-frame sampler and a screencast of the dock's list, the pill, the peek and the chat's sidebar), every change had 3 to 5 frames with no mark at all, and the old mark went in one frame. The living Ledge in the chat's rows and in the peek was cut the same way, and in the chat a row that moved to another group (running to new) dropped its new mark's arrival, so it was simply there. D0123 left this undone.

## Decision
- **One element, one shape.** The mark is drawn by its `::after` alone: a ring of `--mark-ring` in `--mark-tint` (`inset` box-shadow on a circle), cut to a pie of `--mark-pie` by a conic mask, drawn at `--mark-stop` of its size for stop. A dot is a ring as wide as its radius (`--dot-fill`). The three are registered custom properties (`@property`), so they transition; the element and its `data-mark` stay, and `setMark` changes them in place.
- **So a change is a morph, not a cross-fade.** A dot drains to a ring and a ring fills (`--mark-ring`), a dot opens a quarter (`--mark-pie` 360deg to 270deg, a sweep back from twelve o'clock), the stop ring draws in (`transform`), on the soft spring; the colour turns on the fade's curve over the same length. At rest each mark is drawn exactly as before.
- **Its look is `data-shape`, the last mark it drew**, so a mark that goes to `none` fades and shrinks away as itself, and one that comes from nothing (or from under the Ledge) grows in as the new mark, its shape set at once (the shape's transitions are finished; only its opacity and `scale` play).
- **The living Ledge meets the shape in one place.** Where `living` is given (the chat's rows) and in the peek after its one move, the Ledge fades as its dot glides onto the mark's middle (measured, a WAAPI `translate` on the soft spring) while the shape grows there; coming back, the dot glides out of the middle as the shape goes. The two are concentric while both show, so they read as one mark settling, not two read over each other. This is not staggered as D0123's words are: a stagger left 3 to 4 frames with almost nothing there, and the shapes, unlike two lines of words, don't fight.
- **A row's mark changes once it is in its place.** Moving a row (`insertBefore`) takes it out of the document and back, which ends every transition and animation in it; the dock and the chat now set the mark after the move.

## Consequences
- Measured after: no frame without a mark and none with two in any change of the dock's list, the pill, the chat's sidebar or the peek; no change's biggest frame more than a quarter of its pixel change except where a row glides away; worst frame 17 ms. Strips and numbers were made with a throwaway harness, not committed.
- Nothing runs at rest: transitions end, the leaving Ledge is removed when its fade ends, and a mark out of sight, or `arrive: false`, is simply there.
- Reduced motion: nothing grows or glides (`--mark-from` is 1, no `translate`); the ring, pie and colour still turn and the opacity fades, as plain linear fades, and the Ledge fades out and in.
- Forced colours: the shape keeps its geometry and takes the system's colours through `--mark-tint`.
- Not done: the peek's own exit (its line leaving with the island) is the island's motion and is unchanged.

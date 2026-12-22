# D0134: The chat follows a reply to its end, and its hairline stays still

Date: 2026-12-22. Status: active. Changes a part of [D0130](D0130-ink-names-its-colour-and-a-reply-stays-in-sight.md).

## Why
- After a reply was sent in the chat view, the sheet glided to it and then stopped there (D0130's hold): the answer grew below the fold, and the owner had to scroll down to read it.
- While an answer came in, the hairline above the answer field flickered: each new line opened a gap of a few pixels below the end for a frame, and the line came and went with it (it toggled up to every frame of a glide).

## Decision
- **A reply sent in the chat view takes the sheet to its end and keeps it there** as the answer comes in, as when the sheet is followed anywhere else. The person's own scroll still lets go. The dock keeps D0130's hold: it is small, and what was asked is its first line.
- **The hairline over the answer field shows only once the person has left the end** (`stick` is false). While the sheet follows, it doesn't.

## Measured
Headless Chromium, the fake agent's "write at length": the hairline toggled 3 times in 6 s on main with the hold (and on every new line without it); 0 times now. The sheet stays within a line of its end while the answer streams, where on main it was 1,900 px above the end after 6 s.

# D0129: A turn ends in one settling glide, when its last words are written

Date: 2026-12-21. Status: active. Refines D0119 and D0124.

## Context
At a turn's end the room under the answer goes: the working line and the two lines ink.js keeps for words to come.
- **In the chat**, a long sheet at its end left that room empty for about 450ms (D0119 kept short sheets still that way). Then it stepped the scroll by −151px and glided for 300ms, settling 750ms after the turn ended.
- **In the dock**, the old view held the room for 100ms, then stepped −52px, and a second 26px jump came when ink's room went.
- **In both**, the working line went when the result came, so the last words could still be coming in after it (D0124).

## Decision
- **The scroll moves first, the room goes after.** `follower.settle(room, done)` (follow.js) glides the scroll at once, on the follower's spring (`--dur-follow`), to where the end will be without the room. When it arrives, `done()` lets the room go, and as the scroll is already there nothing moves.
- **The room is held by a set height, never animated:** the turn's body in the chat, the stream in the dock, until the scroll has arrived. The 450ms wait is gone.
- **A finished turn ends when its last words are written**, not when its result comes (ink.js `writing`, and `around(change, done)`). Then the working line's fade, ink's room going and the settle start in the same frame. A stopped or failed turn ends at once.
- **Who sees what:**
  - A sheet with nothing to come down to lets its room go at once, and its answer stays still.
  - Someone scrolled up past the room sees nothing move.
  - Someone scrolled within the room gets a FLIP glide for what is left.
  - A scroll by the person during the settle lets the room go at once.
- **Reduced motion:** nothing travels; the room goes at once.
- **Rejected:** keeping the room until it is out of sight, so a long sheet's text never moves. That leaves a lasting empty end.

## Consequences
- **Chat, long sheet at its end:** it moves from the first frame (17ms), at most 18px in a frame, and settles in about 217ms, where it was 750ms with 517ms of empty room.
- **Dock, long sheet:** it moves from 0ms and settles in about 200ms, with no empty room and no jumps.
- **Short sheets:** the answer moves 0px in the chat and 4–6px in the dock. The dock's island still shrinks at the turn's end, as before, and once in three runs that shrink came first and moved the answer up to 23px in a frame.

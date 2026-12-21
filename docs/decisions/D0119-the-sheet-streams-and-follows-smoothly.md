# D0119: The sheet draws a stream in place and glides to its end

Date: 2026-12-21. Status: active.

## Context
With the chat view open, a long streamed reply made it lag: at every frame the turn sheet built the whole reply's markdown again and swapped it in, so the browser laid all of it out each time (about 15 ms a frame for a 34 KB reply on a fast Mac, and only 1.6 ms of that was the parsing). A reply queued while a turn ran also jerked when the turn handed over to it:
- A turn that finished while somebody watched kept the height it had while it worked, so nothing above moved. The moment it became an earlier turn it measured that height again and kept it for good, which left an empty space under it.
- The sheet jumped to its new end in a single frame.
- A reply the runner queued (D0117) was redrawn only at the turn's next event, since a session update redrew the sheet only when its status changed. During a long tool call it was nowhere on the page for many seconds.
- The sheet's scrollbar took up width the moment it appeared, so the text reflowed.

## Decision
- The turn sheet still renders the whole markdown, but it patches the outcome block by block: each block that is the same (`isEqualNode`) stays where it is, so only the reply's end is laid out again. The result is the same DOM as a fresh render.
- A finished turn's held height goes only to the newest turn. About 450 ms later, once what it was doing has faded, it is let go with a transition. An earlier turn holds no height.
- While the person is at the end, the sheet glides there: each frame closes part of the gap (time constant 90 ms). A line of streamed text is caught at once, and a whole new turn rises into view. The person's wheel, touch, key or pointer stops the glide. Opening a session still puts it at its end at once (`follow(true)`). With reduced motion it jumps.
- Every update to the selected session redraws the sheet. A newly queued reply fades in under the working line.
- The sheet and the session list reserve their scrollbar's gutter (`scrollbar-gutter: stable`).

## Consequences
- The fake agent has `write at length`, which streams a long markdown reply (`FAKE_LONG`). Use it to see how the view keeps up.

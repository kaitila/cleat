# D0124: An answer is written out word by word, and the sheet follows it with weight

Date: 2026-12-21. Status: active. Refines D0119.

## Context
Measured in real time while a realistic agent streamed about 3,000 characters of markdown in uneven pieces (2–28 characters every 18–73ms, with a 160-character burst after a pause now and then):
- Every new character appeared at full strength in one frame, up to 152 in a single frame.
- The dock drew the whole answer again on every piece (about 1,000 characters of text torn down and rebuilt per frame with new text); the chat patched block by block (D0119) but still rebuilt its last block.
- Text already on the sheet jumped up to 184px in a frame: the dock went to its end on every resize, a line at a time and 70–180px after a burst, and the chat's glide eased out once per line.
- The working line under the answer moved down with every new line.
- Markdown changed shape on the screen: a table showed as a raw `| Part | What | Size |` line before it was a table, a lone `-` as an empty bullet.
- A turn's end dropped the dock's sheet about 80px at once; the chat's animated a `min-height`, against the transform-and-opacity rule.

## Decision
- **One box, never rebuilt** (`src/web/ink.js`): unchanged nodes stay, text is added to the node it belongs in, and only a real change of structure replaces one. The stored text taking the streamed text's place at the end changes nothing on the screen.
- **What is shown runs a little behind what has come**, about `--dur-ink-lag` (220ms), let out at a rate that follows the backlog, and stops only between whole words. A burst reads as a flow, and a half-written word never jumps to the next line.
- **Markdown whose shape isn't known yet waits**: a marker on its own, a fence's first line, a table's rows before its delimiter row, a link not yet closed.
- **New words come in as colour, not opacity**, through the CSS Custom Highlight API: eight steps, `::highlight(ink-0)` to `ink-7`, from the page's colour to the word's own over `--dur-ink` (240ms). Text is never faded with opacity (docs/design.md), and the highlights add no nodes. A new code block, list item, table row or rule fades in whole.
- **Room is kept under an answer being written**: two empty lines, which new lines are written into, so what is below moves only every few lines and in one glide, not with each line.
- **Following the end is a spring with momentum** (`src/web/follow.js`, settling in `--dur-follow`, 380ms): critically damped, carrying its speed from one line to the next, so a run of lines is one steady drift. Any scroll it didn't make is the person's, and it lets go at once.
- **At a turn's end** the working line fades where it was, and the room it gives back is glided over (FLIP), in the dock and in the chat; the chat's `min-height` transition is gone.

## Consequences
- In both views no character arrives at full strength, at most 28 arrive in a frame, about 2 characters of text are replaced per frame, the worst move of text already there is 26px (it was 184px), and nothing runs at rest.
- Reduced motion: the scroll and the room jump instead of gliding; words still come in, over the short fade.
- The Highlight API's colour on a link's own colour is Chromium's behaviour, which Electron's Chromium shares.
- Not done: at the end of a long chat sheet, the room the working line held waits 450ms before it glides away (the earlier design keeps short sheets still); and the working line goes when the result comes, so the last words may still be coming in for a moment after it.

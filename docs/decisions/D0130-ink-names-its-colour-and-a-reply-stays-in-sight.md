# D0130: The ink names each part's colour, and a reply sent stays in sight

Date: 2026-12-22. Status: active. Refines D0124.

## Context
- **New words came in black in the app.** D0124's ink steps mixed `currentColor` in `::highlight(ink-N)`. The test browser takes that as the text's colour, but Electron 45's Chromium (156) takes it as black. On the dark sheet, new words came in black and then snapped to their colour when the highlight let go. In the real Electron, 31 of 40 frames of a streaming answer had black text, up to 678 near-black pixels in a frame.
- **A reply sent went out of sight.** When the person sent a reply while scrolled up, or during a turn, the sheet followed the answer's end. The prompt they had just sent was pushed out of the top within 150ms (in the chat, 2,796px above the view), and they had to scroll back to it.

## Decision
- **Each part of an answer with a colour of its own also names it as `--ink-own`:** the answer `var(--text)`, its links `var(--accent)`, its quotes, struck-through text and small headings `var(--muted)`. The ink steps mix `var(--ink-own)` toward transparent.
  - A custom property in a `::highlight` resolves on the word's own element in that Chromium; `currentColor`, or a registered `<color>` property set to it, does not.
  - `test/web/ink.test.ts` fails when a `.md` or `.outcome` rule sets a colour without `--ink-own`, or a step uses `currentColor`.
- **`follower.hold(find)` keeps what was sent in sight** (follow.js). After a send, the end the follower glides to stops where the sent prompt's top meets the scroller's, so the answer grows below it.
  - Until the prompt is drawn, the sheet waits where it is, for at most 1.5s, so it never runs ahead and turns back.
  - The prompt is matched by the start of its words (`sentIn`), so an older prompt is never taken for it.
  - The person's own wheel, touch, key or press lets go, and from the end the sheet follows again.

## Consequences
- In the real Electron, no frame of a streaming answer has black text; words come in from faint to their own colour, links in theirs.
- A reply sent mid-turn while scrolled up shows at the top of the sheet in both views, with no reversal of the scroll.
- In the chat, the turns before the new one still fold at once as it starts, as before; the glide to the new prompt follows from there.

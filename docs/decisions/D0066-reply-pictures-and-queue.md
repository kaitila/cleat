# D0066: Pictures in the reply box, and replies queued while a turn runs

Date: 2026-12-02. Status: active. Extends D0056 (pictures pasted in the pop-up) to the chat view's and the dock's reply box; changes the reply box being off while a turn runs. Its queue is mostly replaced by D0117: a reply mid-turn goes to the runner, into the running turn.

## Context
The owner asked to paste pictures into the chat's reply field as the pop-up allows, and to queue messages: typing the next reply while a turn runs instead of waiting for it to end.

## Decision
- **The reply box stays a textarea, carrying `[Image #n]` tokens.** A pasted or dropped picture puts `[Image #n]` at the caret and a chip (the pop-up's, a size smaller) above the box; it uploads through `POST /api/images` at once. × on a chip removes its token and renumbers the later ones; deleting a token from the text drops its chip. Sending waits for uploads and sends `images` with the prompt (the contract's existing `ReplyRequest.images`). The chip styles moved from `prompt.css` to `base.css`.
- **The queue lives in the page (`reply-box.js`), per session, not in the runner.** While a turn runs or waits for approval the box stays on, its hint says Enter queues, and Enter adds a row above the box. When the session goes idle the first queued reply goes in as its own turn, then the next, one turn each. A click on a row takes it back into an empty box; × drops it.
- **Stop or a failed turn pauses the queue**: a quiet note says why, and the first row offers Send now. A 409 for a turn still running or an approval still open keeps the item and waits; any other error pauses with its text.
- The chat view and the dock share the same module, so both behave the same; the dock drains its queues while closed.

## Alternatives
- **The pop-up's contenteditable composer in the reply box:** richer, but the box's keys, autosize and tests are built on a textarea; tokens in plain text give the same result for the runner.
- **A queue in the runner:** survives a closed page and works across windows, but changes the contract and the runner's turn handling; the page-side queue is enough for one person at one machine. Replies queued in a page that closes are lost, which the row being visible makes clear.
- **Joining queued replies into one turn:** fewer turns, but each reply may depend on the answer before it; one turn each matches what a person would do by hand.

## Risk
- A queued reply is sent after the turn ends even if the answer made it moot; the row stays visible until it goes, and × removes it.

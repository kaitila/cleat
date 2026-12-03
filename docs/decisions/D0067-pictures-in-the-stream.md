# D0067: A message's pictures shown in the chat and the dock, from a copy the runner keeps

Date: 2026-12-03. Status: active. Extends D0056 and D0066; changes D0066's reply-box hints.

## Context
The owner asked to see, in the chat view and the dock, that a message was sent with pictures. The chat drew thumbnails only for pictures pasted as `[Image #n]` (`images`, kept in the runner's images folder); a snip sent from the pop-up (`imagePath`, in the shell's temp folder) showed as its path, and the dock drew neither. The reply box's running hint ("Working. Enter queues a reply for when this turn ends.") said too much.

## Decision
- **The runner keeps a copy of every picture a message names** (`keep` in `src/runner/images.ts`): an `imagePath` or an `images` path outside its images folder is copied there under a new UUID when the message arrives, and the event and the agent's prompt name the copy. The shell's clean-up of old clips no longer takes a sent picture away, and `GET /api/images/<uuid>.png` can serve it. When the copy fails, the original path is used, as before.
- **The chat and the dock draw a user event's pictures the same way** (`src/web/pictures.js`): a row of thumbnails under the text, the snip first, then each `[Image #n]`. A path the runner doesn't serve (older events) is a quiet line of text.
- **The reply box's hints are two words:** "Queue a reply" while a turn runs, "Answer above" while a card waits.

## Alternatives
- **Serve the shell's temp folder directly:** no copy, but it widens what the runner serves to a folder it doesn't own, and the clips there are deleted after a while.

## Risk
- Copies add up in the data folder; they are as large as the snips and go with the data folder (`cleat uninstall --purge`).

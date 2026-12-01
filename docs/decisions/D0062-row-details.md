# D0062: A plugin's rows can open to details, which are never kept

Date: 2026-12-01. Status: active. Task T-0020. Extends D0057 and D0060.

## Context
On 2026-12-01 the owner asked to see everything a plugin's source has on one search result, such as contact details and who knows the person and how well. A row holds one line of detail. A view can't hold all of it either: every result would carry private details that nobody opened, and the runner writes a plugin's `view()` to disk (D0057).

## Decision
- **A row may have `more`, a key of the plugin's own, and a plugin may have `details(key, ctx)`.** Opening a row asks for its details then, with `POST /api/plugins/:id/details`. They are fields (`copy: true` adds a Copy button), people under a title, text and links. They are data, like rows, checked and cut to size with the limits an event's details have. A field limit of 40 for both (it was 10) leaves room for a profile.
- **Details are never kept.** The runner doesn't cache them, write them to disk, send them on the socket or log them or the key, and the answer is `no-store`. The page holds them only under the open row. They leave it when the row closes or another opens, when the results or the tab change, when the person types in the find field, and whenever the dock stops being open (`go()` calls `deck.closed()`), since the dock's page lives on while it is closed. Opening the row again asks again. A late answer for a closed row is dropped.
- **A row that opens is a button.** One is open at a time, in its own place, and Esc closes it before the dock. Its own link and Ask are among its details, since a button can't hold a link or another button.
- **One drawing for both.** A row's details and a timeline event's are drawn by `src/web/plugin-details.js`, as text nodes, with `http(s)` links only.
- **A key is kept whole or refused**, never cut: part of one could be another row's.
- **Newer details of a plugin stop the ones under way**, as its searches do, but the two don't stop each other.

## Alternatives
- **Details inside each row:** simpler, but private data for every result would reach the page, and for a `view()` the disk, whether or not anyone opened it.
- **Keeping details for a while, as views are:** opening a row again would be faster, but private data would stay longer, and what was deleted at its source would still show.
- **A window or panel of its own:** the dock is small, and the result would lose its place in the list.

## Risk
- Opening a row takes as long as its plugin does, and opening it again asks again.
- What a person does with the details is theirs: Copy puts text on the clipboard, where clipboard apps may keep it, and Ask starts a session that keeps its prompt. A plugin should leave private details out of a row's `task`.
- A plugin can still log or store what it fetches. It is the person's own code (D0057).
- Closing a row doesn't stop the plugin's work, only what the page would do with its answer.

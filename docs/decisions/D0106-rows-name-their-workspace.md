# D0106: The session lists' rows name their workspace

Date: 2026-12-19. Changes a part of D0093 (the list's rows) and brings back what D0033's group headings told.

## Why
Since D0093 the list is grouped by what is going on (needs you, at work, today), not by workspace, so nothing on a row said which project it was in; only the tooltip did. The owner: "in this view it would be good to see which workspace each session relates to".

## Decision
A row in the chat view's list and in the notch's list shows its workspace's name, small and muted, on the right just before the time (`.entry-where`, base.css), so a one-line row stays one line.

- **Only when it tells something**: no workspace chosen in the filter, and the sessions in this view (the archive or the rest) are in more than one workspace (`namesWorkspace` in `chat-manage.js`).
- A long name is cut with an ellipsis at 40% of the row, so the title keeps the room.
- In the chat view it gives way to "…" with the time under the pointer; in the notch it stays while ⌘ shows the row's key.

## Not chosen
- **The name in the line under the title.** Rows without a line would grow a second one, doubling the list's height.
- **Workspace headings again (D0033).** The list's groups are now what needs the person; a second grouping would split them.
- **A chip or a coloured tag.** The design has no chips; a muted word is enough.

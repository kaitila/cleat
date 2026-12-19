# D0108: A turn that ends in a terminal notifies

Date: 2026-12-19. Status: active. Adds to [D0015](D0015-transcript-sync.md).

## Context
The owner works in Claude Code in a terminal and Cleat said nothing when the agent stopped: the session's row went idle, seen only by opening the dock. Only the runner's own turns recorded a notification.

## Decision
- **The sync records a notification when a terminal's turn ends**: `finished` with the last message, or `error` when Claude Code wrote an API error or a usage limit in place of the answer (a message of model `<synthetic>`), or Codex an `error`.
- **It comes when the session goes idle**, 5 seconds after the ending entry, not with the entry. A turn that goes on at once (a stop hook, the next prompt) says nothing.
- **Only an entry that ends the turn counts**: `stop_reason: "end_turn"`, Codex's `task_complete`. An interrupted turn is silent (the person knows), and so is one that only stopped growing.
- **An end read more than a minute late is no news**: a runner that was off does not peek what ended meanwhile.

## Not done here
- A terminal's permission prompt: it is not in the transcript, so Cleat can't see it.
- Nothing tells whether the person is looking at that terminal, so it peeks then too.

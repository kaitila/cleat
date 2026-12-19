# D0109: One button continues a session that was cut off, and a background session lets go of it

Date: 2026-12-19. Adds to D0015 (replies to sessions open elsewhere) and D0100 (what to say next).

## Why
The owner: "If a session doesn't finish, so it's cut off for some reason, there should be a single button to continue it." Until now they typed "continue". For a session of Claude Code's agent view even that failed, each time, with "That session is running in the background (5c9f4828). Run `claude attach`…": Claude Code resumes no conversation that one of its background sessions holds, also when that session is at rest.

## Decision
- **Continue, over the answer field**, in the chat and in the notch, when the last turn failed, was stopped by the person, or, read from a terminal's transcript, did something and never ended (the sync calls such a turn over after 10 minutes of silence). Not while something is typed: that is then the reply.
- **It sends at once**: "Continue from where you left off." There is nothing to choose, unlike the offers of D0100. A session that failed before the agent had a conversation gets the person's last message again, with its pictures.
- **The queue follows.** Replies queued behind the turn that was cut off are no longer paused once it goes on.
- **The runner asks who holds a conversation** before every reply to a Claude Code session: `claude agents --json`, about 0.1 s. A background session at rest is ended with `claude stop`, which keeps its conversation. One at work is never ended by itself: the reply is refused with a new 409, the page says so, and Send anyway stops it.
- **A failed process's error is said once**, as Claude Code's own words, without "Claude Code process exited with code 1" before it and without the same text again after it.

## Not chosen
- **Continuing by itself after a restart**: a turn may have been cut off on purpose, and it costs.
- **`--fork-session`**: two conversations of the same work, and the agent view keeps the one that stands still.
- **Reading the error and trying again**: the reply would already be on the sheet when the person has to decide.

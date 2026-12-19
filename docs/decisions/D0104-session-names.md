# D0104: Sessions are named by their purpose, in as few words as possible

Date: 2026-12-19. Changes how D0015 and D0020 title the runner's own sessions.

## Why
A session was titled by the first line of its task, so the list read as forty half sentences. The owner: "name them as they're named (for example, in Claude), so it's not just the first prompt I sent, but, in as few words as possible, the purpose of the session. The fewer words, the better."

## Decision
A small model names a session in two or three words, four at most: "can you fix the login button on mobile" becomes "Mobile login button". The first line is the title until the name comes, a few seconds after the start.

- **Only a first line is replaced.** Any other title is a name already: the person's (Rename here, `/rename` in a terminal) or the one Claude Code gave a terminal session. The Agent SDK reports both as `customTitle`, so they can't be told apart; the first line can be told from either.
- **A task that says too little** ("send the invite") is asked about once more when there is an answer, then left.
- **Sessions from before** are named too, twenty in one question, newest first. Naming is not activity: nothing moves in the list.
- **How it asks**: through `plugin-agent.ts` with no tools, so no settings, no transcript, nothing it could run. What people and agents wrote goes in as JSON to be named, and what comes back is one line of at most 40 characters, or nothing.
- **In `claude --resume`** the runner's sessions get the same name, written once no turn runs. One idle for more than a day keeps its old title there, since the write would move it to the top of the picker.
- **When it fails** (offline, signed out) the first line stands; it is tried again after a minute, then at longer intervals, at most an hour.

## Not chosen
- **Claude Code's own automatic title.** It stops when a session is given a title, which the runner does so the resume picker never shows an empty one; it is also four or five words, and comes when it comes.
- **Cutting the first line shorter.** The first words of a request are "can you" and "I want", not its purpose.
- **Codex sessions.** Their tasks were given to another company's agent, and are not sent to Claude for a name.

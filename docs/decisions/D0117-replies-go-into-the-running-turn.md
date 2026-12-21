# D0117: Replies go into the running turn

Date: 2026-12-21. Status: active. Changes D0066's page-side queue, and extends D0116.

## Context
Sending to a session while its turn ran either failed ("Couldn't send: a turn is running", from the pop-up) or, in the chat and the dock, waited in the page until the turn ended and then went in as a turn of its own (D0066). In Claude Code you can type while it works: what you send goes in after the step under way, and the agent reads it mid-turn. With D0116 a turn can now run for as long as its background agents do, so waiting for its end is worse than before.

A second bug had the same root: on resuming a conversation, Claude Code may first run a turn of its own (a notice that background agents were cut off), with an empty result, before the person's prompt. The runner ended the turn at that result, so the prompt ("status?") was never answered: the reply "said nothing".

## Decision
- **The runner queues a reply for the running turn.** `POST /api/sessions/:id/messages` while the runner runs the session's turn (an approval open or not) answers 202 and puts the reply in `SessionMeta.queued`. A turn being stopped or ending still answers 409 `BUSY`, and the pages then hold it as before.
- **Claude Code gets it at once, as streaming input**, as its own prompt sends what is typed meanwhile. It takes it up after the step under way, or as a turn of its own right after the one under way. The runner runs Claude Code with `--replay-user-messages`, so it echoes each prompt, with the id the runner gave it, at the moment it takes it up. Then the reply is stored as a `user` event, where it went in, and leaves `queued`.
- **A turn ends only once every prompt sent to it has been taken up** (`followTurn()`): a result before then is held, as a result is while background agents work (D0116). That also fixes the resumed conversation's early result.
- **What a turn never takes up:** after a successful turn, it runs as the next turn (always the case for Codex, which takes nothing mid-turn). After a failed or stopped turn, it is given back as `unsent` on the `error` or `stopped` event, and the pages put the text back in the reply box, as Esc gives queued messages back in Claude Code.
- **The pages** send a reply at once while a turn runs, and show what is queued under the working line, after the background agents, faint, with "Queued". No hint under the box says so: the placeholder does. The page queue (D0066) is kept only for replies the runner turned away, and those already held by a page.

## Consequences
- What you send mid-turn steers the agent within the turn, as in the terminal.
- A queued reply can't be taken back once sent: Claude Code has it. (Claude Code's own way to cancel one isn't exposed by the Agent SDK.) A Stop before it is taken up gives it back.
- Pictures with a reply given back are not put back: only the text is.
- The person's prompt counts as sent from the moment the turn starts, not when it is handed over: Claude Code may hand it over only after the MCP servers connect, and a resumed conversation's own notice turn (a background shell stopped when the last turn ended) ends in milliseconds, before that. Its result would otherwise end the turn, and the reply would be answered with nothing.

## Why not
- **Keep the queue in the page and send at the turn's end** (D0066): the reply waits for the whole turn, which can now include background agents, and a reply that should change course comes too late.
- **Feed the queue to Claude Code at a step's end ourselves:** Claude Code already decides that, as in the terminal.

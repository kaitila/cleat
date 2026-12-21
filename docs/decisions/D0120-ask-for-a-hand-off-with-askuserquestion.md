# D0120: Ask the person for a hand-off with AskUserQuestion

Date: 2026-12-21. Status: active.

## Context
A session using Claude in Chrome reached Cloudflare's sign-in page. Claude Code has no built-in way to wait for the person in the browser, so the agent ended its turn with "Please sign in". In Cleat that read as finished, not as needing the person. They had to notice, sign in, and come back to type "signed in" before it went on. In a terminal it's the same, but there the person is watching.

## Decision
- The runner adds a few sentences to Claude Code's own system prompt (`systemPrompt: { type: "preset", preset: "claude_code", append: HAND_OFF }` in `src/runner/agent-claude.ts`). When the agent can't go on until the person does something themselves outside the conversation (sign in, a captcha, approving on their phone, entering a code, plugging in a device), it asks with the AskUserQuestion tool instead of ending the turn. The tool gets one question saying exactly what to do and where, with the options "Done" and "Not now".
- Cleat already shows an AskUserQuestion call as needing the person, with its options as buttons (D0039). The turn waits there and goes on when they answer: Done to check and go on, Not now to stop and say where it left off.

## Consequences
- A sign-in wall shows as "needs you". One press of Done carries on, in the same turn.
- Checked with real Claude Code: a script that fails with a 401 until a token file exists. The agent asked through AskUserQuestion with Done and Not now, then re-ran the script after Done and answered.
- Claude Code records a conversation's system prompt on its first request, so conversations begun before this keep their old prompt until they are compacted. New ones get it.
- Codex sessions are unchanged.

## Why not
- **Read the turn's last message and guess that it asks for something:** words can't say reliably whether a turn needs the person, and the turn would still be over: they'd still have to type to go on.
- **A Cleat tool of its own for hand-offs:** AskUserQuestion already waits for the person and has its UI on every page.

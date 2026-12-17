# D0087: `/` in the task box and the reply offers the session's slash commands

Date: 2026-12-17. Status: active. Task T-0034. Follows D0084 (Intuition).

## Context
The owner wanted to send `/` commands from Cleat's fields, with autocomplete, as in Claude Code's own terminal. A `/compact` typed into the pop-up or a reply already reached the agent as its prompt (the SDK runs slash commands from the prompt), but nothing said which commands a workspace has.

## Decision
- **The runner keeps each folder's commands** (`src/runner/commands.ts`), per agent, in memory. The first ask (`GET /api/commands`) opens Claude Code in that folder with no prompt and asks `supportedCommands()`: the folder's and the person's settings are read, for their commands, skills and plugins, but hooks are off, no MCP servers start and nothing is kept, so no turn runs and nothing is spent. After that every turn in the folder replaces the list at its init message and whenever a `commands_changed` message pushes a new one.
- **What is offered**: built-in commands, the project's and the user's commands, skills and plugins' commands, each with where it comes from; Claude Code's internal ones and the terminal's own (`terminal_slash_commands`, or a known list before a turn has said) are left out. Codex offers none.
- **The pages** (`src/web/slash.js`): typing `/` at the start of the pop-up's task box or a reply opens a list under the field, up to six, filtered by prefix: ↑ ↓ choose, Tab or Enter fills in `/name `, Esc closes it; no match says Enter sends it as text. Sending `/name args` is an ordinary prompt.

## Why not
- **A fixed list in the pages**: misses each workspace's own commands and skills, which are the useful ones.
- **Starting a real session to list them**: costs a turn and runs the workspace's hooks.

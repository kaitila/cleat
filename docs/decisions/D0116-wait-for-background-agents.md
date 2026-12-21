# D0116: A turn waits for its background agents

Date: 2026-12-21. Status: active.

## Context
A session that started background agents (the Agent tool with `run_in_background`, or a workflow) showed as tied up as soon as the main agent said "Waiting on the three research agents": the runner ended the turn at Claude Code's first `result`, closed the input and so ended Claude Code with them. The agents were cut off, and nothing said they had been at work.

## Decision
- The Claude driver follows Claude Code's `system/background_tasks_changed` (the whole set of live background tasks, each time it changes) and keeps the agents and workflows (`local_agent`, `local_workflow`, `remote_agent`) that aren't housekeeping (`ambient`). Background shells and watchers are left out: a dev server may run for good.
- A successful `result` while any of them works is held, not sent: the turn goes on and the session stays `running`. When they are done Claude Code takes up what came of them in a new model turn, and the first `result` with none at work ends the turn. A failed result ends it at once (`followTurn()` in `src/runner/agent-claude.ts`).
- Should no new message come within two minutes of the last agent being done, the result held ends the turn.
- The runner sends them as `SessionMeta.agents` (id, description, kind). The turn's end drops them.
- The pages show them under the working line, in the chat and the dock: each one's kind and what it was asked to do. With no step under way the line, and a list row, say "Waiting on 3 agents".

## Consequences
- The agents finish, and the session is tied up only once their results are in the answer.
- A reply waits until then (it is a running turn). Stop ends the turn and, as Claude Code does without a per-task stop, its agents too.
- Codex sessions are unchanged.

## Why not
- **End the turn and show the agents as still at work**: Claude Code ends with the turn's input, so they would not be.
- **Pair `task_started` with `task_notification`**: a missed one would leave an agent shown for good; the level signal can't.

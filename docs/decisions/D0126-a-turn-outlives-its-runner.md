# D0126: A turn outlives its runner, and the next runner follows it to its end

Date: 2026-12-21. Status: active. Refines D0122 and D0015.

## Context
A session started three background agents, said "I've started three investigators", and then showed nothing at work: no agents, no running state, just the answer as if the turn were done. Its events showed what had happened:
- 13 seconds after the agents started, the runner was restarted. The runner has no SIGTERM handler, so `cleat stop`, `cleat restart`, an update or a crash end it at once, and bun leaves every Claude Code process it started running on its own. The turn's Claude Code went on with all three agents (it was still writing its transcript minutes later), but the new runner recorded the turn as failed ("Cleat restarted") and, since D0122, its agents as "cut off".
- The transcript sync then read the turn again from where its cursor stood before the turn began, and stored the whole turn a second time, ending with a successful `result` that hid the error. The session showed idle and done.
- A reply to such a session starts a second Claude Code on the same conversation while the first still works on it. Both write to the same transcript and the same files, and the second can't see what the first does. This happened during the stress test itself.

## Decision
- **Each turn's process is known.** Claude Code is started through the SDK's documented `spawnClaudeCodeProcess`, the same way as the SDK's own local spawn (`spawnTold`), so the runner learns its pid. `turn-processes.json` in the data folder keeps the pid of every running turn, from its start to its end.
- **A runner started again adopts a turn whose Claude Code still runs** (`TurnProcesses`, `claudeAlive`: the pid is alive and its command is Claude Code's, as pids get reused). The store keeps that session `running` with its agents (`Store` recovery), instead of recording "Cleat restarted". An approval left open is still denied, since nobody can answer the old process's request.
- **The sync follows an adopted turn through its transcript until its process ends.** It stays a plain running turn, not "working in the terminal", even through quiet stretches while its agents work. Claude Code's `<task-notification>` entries become `task_ended` events, so agents and shells that come back are said and leave the list (also in terminal sessions). The model's stops in between store no `result`. When the process ends: what it wrote last is stored, anything still listed is cut off, the turn's `result` is its last words, the session is idle and the person is notified. A reply sent to the runner before is sent as the next turn.
- **The sync's cursor follows the runner's turn as it stores it.** The driver reports each conversation message it stored by its transcript key (`written`, the SDK's uuid, which is the transcript entry's), and the sync saves it at once (`turnWrote`). A runner started after one that stopped mid-turn reads only what came after, so nothing is stored twice.
- **A reply to an adopted turn waits for force** (`STILL_AT_WORK`, which the pages already answer with "Sending stops that"). With force, and on Stop, the old process is ended first (SIGTERM, then SIGKILL after 5 s), so two Claude Codes never share one conversation.
- A turn whose process ended with the runner fails as before, but the transcript is no longer read again from the turn's start.

## Consequences
- Stopping or restarting the runner no longer cuts a Claude Code turn off: it goes on, and the next runner shows it at work and says how it ended. `scripts/smoke-adopt.ts` checks this with real Claude Code: a background shell keeps working through a SIGTERM to the runner, and the new runner shows the shell's end and the agent's report of its output.
- `cleat restart` and updates still wait while a turn runs (`inTheWay`), and don't need to any more for Claude Code. That is left as it is for now: a Codex turn and an open approval would still be cut off.
- While the runner is stopped, an orphaned turn can't get an approval. Claude Code's own handling of the closed pipe decides; in auto mode that is rare.
- A reply queued with pictures before the restart goes on with its words only: the store kept no pictures for it.
- Codex turns are not adopted.

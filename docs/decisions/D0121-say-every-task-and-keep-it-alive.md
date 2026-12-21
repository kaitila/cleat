# D0121: Every agent and shell is shown while it works, and its end is always said

Date: 2026-12-21. Status: active. Refines D0116 and D0118.

## Context
A second stress test against real Claude Code (a background shell, a background shell that fails, a foreground subagent whose command fails, a background agent stopped with TaskStop, and two background agents, one of which put its own work in a background shell) found work going quiet or being cut off without a word:
- **A background shell was killed without a word.** Claude Code says `idle` while a background shell still runs (D0118). The turn ended there, its process with it, and the shell died. The agent never said what it printed or that it failed, and the person was never told it had stopped. The same thing cut off a subagent that was waiting on its own background shell, so it never reported back.
- **Nothing said when a subagent or shell came back, failed or was stopped.** Claude Code says so in `task_notification`, but the runner ignored it. A background Agent call's row showed "Async agent launched" as its result, which read as done.
- **Work still running when the turn ended (Stop, a failure, the runner stopping) just left the list.**
- **A call whose result never came** showed nothing on its row once the turn was over.
- The list only had background work, and said nothing about what each item was doing.

## Decision
- **The turn stays open while any background agent, workflow or shell works**, even when Claude Code is idle. A shell lives as long as the turn does, as the code already meant: a dev server keeps the session running ("Waiting on a shell") until it ends or the person stops it, and a reply goes into the running turn (D0117). When the last one is gone and Claude Code stays idle, the result it holds ends the turn after `IDLE_SETTLE_MS` (15 s); its hand-back or notice usually starts a new model turn first.
- **`TaskWatch`** (`src/runner/agent-claude.ts`) follows `task_started`, `task_progress`, `task_updated`, `task_notification` and the level signal:
  - `SessionMeta.agents` gets `doing` (the task's latest progress line) and also lists the subagents a call runs in the foreground (`foreground: true`). Those aren't waited on: their call is.
  - Each background run's end becomes a **`task_ended`** event (`completed`, `failed` or `stopped`), said once per run. A resumed task is a new run and gets its own end. An agent that "completes" while its own background work still runs hasn't reported yet, so its end isn't said until its resumed run ends.
- **Cut off:** when a turn ends with background work still listed (Stop, an error, the runner stopping and recovering), each item gets a `task_ended` with `cut_off` before the turn's last event.
- **The pages** show each end as a line in the steps ("The agent came back: …", "The command failed: …", "… was cut off when the turn ended: …"), in rose when it went wrong. A call row with no result once the turn is over says "didn't finish". Agent rows say what each one is doing, quieter, after what it was asked.

## Consequences
- `scripts/smoke-tasks.ts` checks this with real Claude Code, and the five probe scenarios all report back now.
- A session whose agent started a dev server in the background stays `running` until that server ends or the person presses Stop. That is what really happens: the server only lives while the turn does.
- The event list has one more kind, `task_ended`, and `BackgroundAgent` has `doing` and `foreground`. Older pages show `task_ended` as an unknown note.

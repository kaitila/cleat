# D0121: Background agents show what they are doing

Date: 2026-12-21. Status: active.

## Context
Under "Waiting on 3 agents" each background agent was a bare line of what it was asked to do, with nothing to say whether it was at work. The steps under it showed Claude Code's checks on them (`TaskOutput` and the like) as a wrench and a raw task id, which told the person nothing.

## Decision
- The Claude driver reads Claude Code's `system/task_progress` and adds each agent's last tool, by name, to `SessionMeta.agents` as `lastTool` (not for a shell). A change of tool sends the list again; the same tool doesn't.
- Each agent row starts with an icon: its last tool's (tool-icons.js), else its kind (an agent, a workflow, a shell), and ends with that step in a word, quietly ("Reading").
- When an agent starts, or begins another kind of step, its icon makes its one small move (playIcon), as a step's icon does. It doesn't loop: design rule 1, nothing pulses or breathes; the living mark is the one thing that moves for long.
- The calls that only check on or stop a background task (`TaskOutput`, `TaskStop`, `BashOutput`, `KillShell`) are left out of the steps while agents are listed, and are never summed up by their id: they say "Checking on a background task" or "Stopping a background task".
- `agentProgressSummaries` (a model-written summary per agent) is not turned on: it costs model calls, and the tool says enough.

## Consequences
- The session's metadata is written each time an agent begins another kind of step.
- Codex sessions are unchanged.

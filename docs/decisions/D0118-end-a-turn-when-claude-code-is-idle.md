# D0118: A turn ends when Claude Code says it is idle

Date: 2026-12-21. Status: active. Refines D0116 and D0117.

## Context
A stress test against real Claude Code (background agents, nested agents, replies queued mid-turn, Stop, approvals, a background shell) found two ways a turn still ended too early:
- **Three background agents:** as they finish, each one's hand-back and task notification is queued, and Claude Code works through them as several model turns in a row, each with a result. When the last agent left the list, the runner ended at the next result ("Waiting."), and the real answer came after the turn was over.
- **A reply after a Stop:** the new Claude Code process first ran its own notice that the agent had been stopped, with an empty result. The runner was still holding the person's prompt back while the MCP servers connected (D0050), so the prompt didn't count as sent yet. The turn ended on the notice's empty result, and the prompt never reached Claude Code: the "said nothing" bug again.

## Decision
- The runner runs Claude Code with `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`, so it reports `system/session_state_changed` (`running`, `requires_action`, `idle`). It says `idle` only once its queue is drained and no background agent works. A background shell doesn't keep it running.
- With that signal, a successful result is held, and the turn ends when Claude Code is idle and has taken up every prompt sent to it (`followTurn()`). A failed result still ends it at once. Without the signal (an older Claude Code), the D0116/D0117 rule stands.
- The person's prompt counts as sent from the start, not once the MCP servers are settled (as #163 had already made it, for a background shell's notice).

## Consequences
- In the stress test all eight scenarios pass. They cover a foreground subagent, three background agents, nested agents, a reply while it waits on an agent, two replies during a tool call, Stop and a reply, a background shell, and an approval while an agent works.
- A background shell still ends with the turn, since nothing keeps Claude Code's process alive once the turn is over. That is unchanged.

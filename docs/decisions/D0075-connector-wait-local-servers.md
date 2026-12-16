# D0075: No MCP server list is settled before 1.5 s, not only an empty one

Date: 2026-12-10. Status: active. Task T-0025. Amends D0058.

## Context
The owner, on 2026-12-10: when a new session starts, it sometimes says a connector has dropped when everything should be fine. D0050's wait and D0058's empty-list rule were in place.

The list from `mcpServerStatus()` fills in steps. Measured on the owner's Mac (SDK 0.3.322, a `mkdtemp` folder with a `.mcp.json` holding one stdio server that answers at once, polling every 50 ms): the workspace's server is listed `pending` at ~140 ms and `connected` at ~195 ms, and the claude.ai connectors are listed, `pending`, only at ~400 ms. For those ~200 ms the list is non-empty and has nothing `pending`, so `mcpSettled` took it as settled whenever a poll landed there: in 1 of 3 runs it ended at 407 ms with one server listed, and the prompt went out without the connectors. Cleat's own repo has such a server (`foreman` in `.mcp.json`), as may any workspace or the user's config.

## Decision
`mcpSettled` takes no list as settled until `MCP_LIST_MS` (1.5 s, D0058's `MCP_EMPTY_MS` renamed) after the first answer; after that it is settled once none of its servers is `pending`, and an empty list counts as no servers. The 10 s cap still holds. With the fix, six runs of the same probe all waited for the connectors (2.7–3.4 s, all 11 that can connect connected).

## Alternatives
- **Wait until a `claude.ai …` server is listed**: ties the runner to Claude Code's naming, and a person with the claude.ai connectors turned off would wait the full cap every turn.
- **Wait until the list's names have stopped changing for a while**: the same delay in practice, with more state.

## Risk
- A turn whose servers are all local and connect fast starts up to 1.5 s later than before, as a turn with none already did (D0058).
- If the claude.ai connectors are ever listed later than 1.5 s after the first answer, the wait can end early again.

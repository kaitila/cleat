# D0111: A turn at work in Cleat can be moved to the terminal

Date: 2026-12-19. Adds to [D0016](D0016-synced-sessions-in-the-pages.md) (Continue in terminal) and [D0109](D0109-continue-what-was-cut-off.md) (who holds a conversation).

## Why
The owner, with a session continued in Cleat: the terminal "shows that it's open in another place, and I can't enter it. It also doesn't show that it's actually running." Claude Code's agent view (`claude agents`) lists such a session under Completed as "Open in a terminal", and refuses to open it: "Can't open — this session is running in another terminal". That other terminal is Cleat. Claude Code opens only what its own background service runs; for an SDK process there is no way in, and none to say it is at work. Once Cleat's turn ends the agent view opens the session as before.

## Decision
- **The same menu item moves it.** While a turn runs here, "Continue in terminal" is "Move to terminal": the turn is stopped, and goes on as a background session of Claude Code (`claude --bg --resume <id>`), under the same id. It takes about two seconds. The agent view then shows it working and opens it, and the command on the clipboard (`claude --resume <id>`) does too. `cleat resume` moves it first as well.
- **Cleat keeps following it** through the transcript, as any terminal's turn, and a reply brings it back as D0109 says.
- **The agent is told what happened.** An interrupt stands in the conversation as a tool call the person rejected, and in auto mode the classifier then refused to let the agent do that step again. So its prompt says that the move interrupted it and nothing was rejected.
- **A message that hadn't reached it goes along.** A turn waits up to 10 seconds for connectors before its prompt goes in (D0050); stopped before that, the conversation doesn't have the person's last message, so the runner looks and the agent is given it.
- **What was queued waits.** Queued replies are paused as after Stop, in every page: sent by themselves, the first would pull the session out of the terminal again.
- **No flags for a session the agent view already has.** It keeps the options it was started with, and Claude Code answers any flag by starting a copy under a new id. One it doesn't know gets the workspace's permission mode (`default` is `manual` on the command line) and the session's title. A copy started all the same is stopped, and the move counts as failed.
- **When Claude Code doesn't take it** (an untrusted folder, say) the session is stopped here, the page says why, and Continue (D0109) goes on here.

## Not chosen
- **Running every reply in the background service.** The agent view would then always show it. But Cleat would lose the text as it streams, and with it the questions and approvals: they could come back only through a `PermissionRequest` hook, which can't be given to a session the agent view already has (see the flags above), only written into the person's own Claude Code settings. Tried on 2.1.353: such a hook's answer does reach the session, with the terminal's dialog open beside it, so this is the way if it is ever wanted.
- **Writing Cleat's state into `~/.claude/jobs`**, so the agent view says "working": that folder is Claude Code's own, and the session still couldn't be opened.

## Known limits
- The step the turn was in is done again.
- Claude Code sometimes goes on calling a finished background session `working`. A reply from Cleat is then refused as still at work, and Send anyway sends it.

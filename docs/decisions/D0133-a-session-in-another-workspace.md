# D0133: A session in another workspace can be offered, and the snip says its guess

Date: 2026-12-22. Status: active. Adds to [D0099](D0099-rest-of-still-water.md), [D0131](D0131-what-is-around-a-task.md) and [D0132](D0132-a-picture-of-a-sessions-own-words.md).

## Why
The owner snipped the launch post that "Launch post angles" had written and typed "now is this still too sloppy for a launch post? how could I unsloppify this?". Nothing was offered: "it still doesn't detect the answering sessions good enough". The session was in the cleat workspace and the pill was on agents, and the guess only ever looked at the pill's workspace. "launch post" alone would have matched it. The snip also never said what it guessed (only ⌘K showed it), and it didn't know what came of each session, so D0132's picture of a session's own words could not match there at all. D0132's replay had the same blind spot: it only let the right session's own workspace compete.

## Decision
- **This workspace first, exactly as before.** Only when none of its sessions is plainly meant are the other workspaces' looked at (the newest 20 at rest): one of them is offered with **two words of its title typed**, or a picture of what came of it (D0132), at 0.7 of the score, against all the sessions of both, and as clear of the next as ever. The row says where it is: "↳ Continue Launch post angles in cleat". Taking it sends the task to that session; the pill stays.
- **One word of a title is enough for a session at work in the last half hour**, when the task has another telling word ("the installer should be quieter"). "status?" alone is not.
- **The snip guesses as the pop-up does**: from the task, what the snip shows and what came of each session (glances, as the pop-up has them), in every workspace. It never takes by itself: the hint line names it, "⌘K reply to Launch post angles", and ⌘K opens the picker on it.

## Measured
`scripts/eval-continue.ts` replays every task sent through Cleat (112 replies, 58 new tasks) against the sessions there were, in every workspace, with what each had last said and what each picture showed. Many replies were typed in the dock and say nothing of where they go ("merge this"), so "none" stays high; the runs are compared with each other.

| Pill on | Right replies | Wrong | New tasks offered something |
|---|---|---|---|
| The task's own workspace | 21 → 26 | 10 → 10 | 13 → 15 |
| The workspace of the task before it (as the pop-up keeps it) | 17 → 24 | 8 → 8 | 14 → 15 |
| The other workspace | 0 → 8 | 3 → 5 | 6 → 13 |

## Not chosen
- **One title word for another workspace's session**: with the pill on the other workspace, 24 right but 12 wrong.
- **A title word and two words of what came of it, for another workspace**: more wrong than right ("scroll" matched a page's mobile scroll session).
- **Scoring every workspace's sessions together from the start**: a near session elsewhere made this workspace's plain match unclear, and two right offers were lost.
- **A higher picture bar for another workspace** (16 to 30 shared words instead of 12): no change in the counts.

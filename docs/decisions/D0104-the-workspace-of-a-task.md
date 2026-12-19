# D0104: The pop-up remembers the workspace, and offers the one a task is about

Date: 2026-12-19. Status: active. Adds to [D0099](D0099-rest-of-still-water.md).

## Why
The owner: "you're working in one workspace at a time, most likely. Could we somehow make it remember which workspace you have selected? Or even better: when you write out the prompt, it would automatically detect the workspace and suggest."

## Decision
- **A pick is kept at once.** Picking a workspace in the pop-up (a pill, its key, the list, the offer) tells the runner (`PUT /api/workspaces/last`), so the next pop-up opens on it. Before, only starting a task there did. A task started anywhere still sets it: the last of the two wins. It is the runner's `lastUsed`, so the snip and the dock's start follow it too. Answering a session elsewhere doesn't change it.
- **"↳ Switch to <workspace>"** comes in the row of "↳ Continue <session>" when the words are plainly about another workspace. ⌘K or a click switches. **Never by itself**, as with Continue: a task that starts in the wrong repository is worse than one more key.
- **How it knows** (`whereabouts.js`): the workspace said as the place ("in cleat", "cleat: …") decides alone. Else the words are weighed against the titles of each workspace's newest 80 sessions and against the names, and at least two have to point the same way. No model, and nothing leaves the page.
- **Which is offered:** a place said outright, then a session here that goes on, then a workspace the words lean to.
- **A pick with the task written is final for that task:** no other workspace is offered until the field is empty again.

## Measured
On one person's own 114 sessions in two workspaces, each title judged with only the sessions before it: in the wrong workspace it offered the right one for 34 of 99, and in the right one it offered to leave for none of 99. Short titles say little, so it is mostly quiet, which is the side to err on.

## Not chosen
- **Switching by itself** when it is sure: the pill would change while one types.
- **Asking a model:** slow for a row that has to come as one types, and it costs a call per task.

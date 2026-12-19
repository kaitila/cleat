# D0103: A workspace shows its git worktrees' sessions too

Date: 2026-12-19. Status: active. Changes one point of [D0015](D0015-transcript-sync.md).

## Context
The owner had five Claude Code sessions working in one repo and Cleat showed none of them. D0015 listed a workspace's transcripts with `includeWorktrees: false`, because a worktree is another folder. But a background session moves into a worktree of its own before it edits anything, and its transcript moves along, so the sessions doing the work were the ones left out. One that Cleat had already imported froze at the move and kept the old folder.

## Decision
- **A workspace that is a repo's main checkout lists its worktrees' sessions too**, under the workspace's name. The limits stay: 30 days, the newest 50 for the workspace and its worktrees together.
- **A workspace that is itself a worktree, or a folder inside a repo, lists its own folder only.** The SDK gives every checkout of the repo for any of them.
- **A worktree that is a workspace of its own keeps its sessions.**
- **A terminal session's `cwd` follows its transcript**, so a reply and the copied resume command use the folder it is in now.
- **A session whose last entry called a tool stays `running`** (until its result, or the 10 minutes). D0015 made it idle 5 seconds after any assistant entry, so a session waiting on a build or its tests looked finished.
- **A turn in a terminal doesn't hold back a restart or an update.** It is another process's and goes on without the runner; with worktrees listed, one is nearly always running.
- **A reply to a session whose folder is gone is a 400** that names the folder: worktrees are removed when their work is merged.

## Not done here
- Codex threads: a thread keeps the folder it started in, and only the workspace's own folder is matched.

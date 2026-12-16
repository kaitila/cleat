# D0083: `cleat update` installs main's newest commit by its sha

Date: 2026-12-16. Status: active. Task T-0032. Refines D0045's update of an install made with `bun install -g`.

## Context
After PR #107 merged (8b5b377), `cleat update` printed "installed cleat@github:kaitila/cleat#4981510", the main before it, and then `up` said "already running": the code bun put down was the old code, so the runner's build id matched and nothing was restarted. `bun add --global github:kaitila/cleat` with no commit may be answered from bun's cache; `bun add --global github:kaitila/cleat#<sha>` with the exact commit got the new one.

## Decision
- For a package install, `update` first learns main's newest commit: GitHub's API (`GET /repos/kaitila/cleat/commits/HEAD` with `Accept: application/vnd.github.sha`), else `git ls-remote https://github.com/kaitila/cleat HEAD` when git is on the PATH. It installs `github:kaitila/cleat#<sha>`. When neither answers it installs nothing and exits 1, with the command to run by hand: installing the bare spec could quietly bring back the cached copy.
- It says which commit this copy was at (bun's global `bun.lock`, else the pinned spec in its `package.json`; `git rev-parse HEAD` in a clone), which it installed, the new code's build id and the build the running runner reports (`/health`).
- The restart stays `up`'s, run from the new code in a new process: `start` restarts a runner whose build id differs from the code's (D0011), or keeps it while sessions run. With the right code installed, the build id differs whenever the runner's code changed.

## Why not
- **Clear bun's cache first** (`bun pm cache rm`): it removes every package's copy, and still leaves which commit was installed to bun.
- **Always restart the runner after an update**: a commit that changed only docs or the shell would cut off running sessions for nothing; the build id already says whether the runner's code changed.
- **The bare spec when GitHub can't be reached**: that is the bug.

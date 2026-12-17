# D0073: A runner from an earlier login is replaced, and a login check that fails says so

Date: 2026-12-07. Status: active. Extends D0011 (a stale runner is restarted), D0019 (`doctor`'s login check) and D0034 (`GET /api/agents`).

## Context
On 2026-12-07 the settings page said Claude Code and Codex were "not logged in", and new sessions failed with Claude Code's own "Not logged in · Please run /login", while `claude auth status` in a terminal said `"loggedIn": true`. The runner had been up since the day before.

What was found, on the owner's Mac:
- Not a timeout: the runner's `auth status` exited in about 100 ms. Not the environment (the same variables), the working folder (the same inode), open files (23), or stale code (no change to the status code or the SDK's binary since the runner started).
- Run inside the runner (a plugin file the runner imported, then removed), `claude auth status` exited 1 with `"loggedIn": false, "authMethod": "none"`, and every keychain call failed: `security list-keychains` with `SecKeychainCopySearchList: One or more parameters passed to a function were not valid` (errSecParam), `find-generic-password` with exit 44. Both agents keep their login in the macOS keychain, so neither found it.
- The same commands from a fresh launchd job worked. So did a detached child left behind by a launchd job that was then removed, so being orphaned is not the trigger.
- `id -A` gave the runner audit session 100021 and every process of the current login 100272. `last` showed the console login of the day before ending and a new console login at 12:14 local. The runner (started by the shell at that earlier login, detached, so it outlives the shell on purpose) was the only process left from the old session. Its keychain access was torn down some time after the logout. New sessions still worked at 10:20 UTC and failed from 12:01 UTC. The one session started before the logout kept working, as it held its token in memory.
- When the shell started at the new login, `cleat start` found the old runner answering with the same build, and kept it.

And why it was hard to see: `machineOutput` turned a non-zero exit, a timeout and a failed spawn alike into null, and null into "not logged in", without a line in the log. Claude Code and Codex both exit 1 when they really are logged out, so the exit code alone can't tell a logout from a failure either: a really logged-out Claude Code answers exactly as this runner did.

## Decision
- **The login session is on `/health`.** On macOS the runner takes its audit session id (`asid` from `/usr/bin/id -A`, no privileges needed) once at its start (`src/runner/login-session.ts`), prints it in its log, and reports it as `loginSession` (null elsewhere, or when `id -A` doesn't say).
- **`cleat start` replaces a runner from another login session**, as it replaces one with other code (D0011): the shell runs `start` at every login, so the runner of the new login replaces the old one. A runner with a session running or waiting for approval is kept as before (exit 3, `cleat restart` names them). Not knowing either session (another OS, an older runner) is never a reason to replace one.
- **A login is "in" or "out" only when the agent said so.** `AgentStatus` gains `login` (`"in"`, `"out"`, `"unknown"`) and `reason`. Claude Code's answer is the JSON's `loggedIn`, whatever the exit code. Codex's is "Logged in…" (exit 0) or "Not logged in". Anything else is "unknown", with what failed: a timeout, a command that couldn't start, or an exit code with the first line of stderr.
- **On macOS an "out" is checked against the keychain**: `security list-keychains` must succeed, or the answer is "unknown" ("the macOS keychain can't be reached from here…"). It takes a few milliseconds and only runs for an "out".
- **A failed check is logged and not kept.** Each failed command goes to the runner's log with the command, its exit code, how long it took, whether it timed out and the first lines of stderr. An answer with an "unknown" login is asked again on the next request instead of being kept for 30 seconds.
- **"Couldn't check" is shown as such.** The settings page shows "Couldn't check" in amber with the reason and "Try: cleat restart", never red "Not logged in". `cleat doctor` reads the whole run (exit code, stdout, stderr) through a new `run` probe, says "couldn't check: <reason>" instead of "not logged in", and also asks the runner's `GET /api/agents`: when the runner doesn't see a login the terminal sees, it adds a line ("runner: Claude Code login") with `cleat restart`.
- **Nothing is blocked on a failed check.** No session start waits on the status, as before. A test pins this: a runner whose check times out still starts and runs a session.
- `CLEAT_LOGIN_SESSION` (through the config, as `CLEAT_BUILD_ID`) stands in for `id -A` in tests, so `cleat start`'s replacement is tested on any OS.

## Alternatives
- **The runner restarts itself when its keychain is gone.** A child keeps its parent's audit session, so a runner that restarts itself is still in the dead session. Only a process of the new login, which the shell's `start` is, can start a runner that works.
- **Reading the keychain's state some other way (`launchctl procinfo`, the launchd socket in `SSH_AUTH_SOCK`).** `procinfo` needs root, and `SSH_AUTH_SOCK` is often set by an SSH agent. `id -A` is part of macOS and needs nothing.
- **Telling a failure from a logout by the exit code**, as the bug report first suggested. Both agents exit 1 for a real logout, so that would make every logout "couldn't check".
- **Keeping the runner out of the shell's login (a launch agent of its own).** A larger change to how the runner is started (D0023, D0045) that this cause doesn't need.

## Risk
- A runner kept because a turn was running when the new login started stays in the old session until `cleat restart`. The settings page and `cleat doctor` now say so.
- macOS may change what `id -A` prints. Then `loginSession` is null and a runner is never replaced for its session: the check's "couldn't check" still shows the cause.
- The keychain probe could fail for another reason (a damaged keychain search list). Then the login is "unknown" with `security`'s own words, not a wrong "not logged in".

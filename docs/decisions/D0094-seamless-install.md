# D0094: The install line: one calm line per step, an app that really started, and four questions at most

Date: 2026-12-19. Status: active. No foreman task (asked for in a session by the owner). Builds on D0047 (the script), D0079 and D0085 (the app asks the rest), D0083 (the newest commit by its sha). Amends the output of D0089 and the questions of D0030 and D0091.

## Context
The owner asked for an install flow that is "super seamless" and in the new design. The published line, run for real on a clean Linux home, showed: no moving mark during setup, whose stdin is curl's pipe, so the app's download of over 100 MB was a silent wait; `cleat` not found in a new terminal, though the script said it would be; "App started" when Electron had ended at once (Ubuntu 23.10 and later block its sandbox, or a library is missing); a rerun that dropped workspaces whose folder was away and turned start at login back on; an interrupted install that lost the first run; and every failure said twice, with commands the person didn't have yet.

## Decision
- **Moving is not asking.** `Term.live` (stdout is a terminal) draws the mark; `Term.interactive` (stdin too) asks. The mark is the Ledge in braille, two columns, in the script and in setup alike, still again when the step ends.
- **One line for each thing a person would wonder about:** bun, Cleat, the agent, the app, started. Saving the settings and linking the command are silent unless they fail. One bold line ends it, then what to do next.
- **Colours** are one set of mid-tones (`TONES` in `src/cli/ui.ts`, copied in install.sh, a test keeps them equal), at least 4:1 on white and on the dark ground, because terminals don't reliably say which they are. 24-bit, 256, else the terminal's own 16; none with NO_COLOR or into a pipe. Hotkeys are words, not keycaps.
- **`cleat setup` on a terminal** asks: sign in (only when signed out), folders, permission, and one "Keep these?" for the keys, start at login and plugins. "Change" opens those one by one. The install line asks nothing.
- **The agent:** Claude Code, unless a new config finds it signed out and Codex signed in.
- **Started means it runs.** `startAndWait` waits for the shell's pid; an app that ends is run once more for its words, and the failure names the cause: a missing library, no display, or the sandbox, with the `sudo chown … chmod 4755 chrome-sandbox` line. Cleat never runs it, and never passes `--no-sandbox`.
- **A rerun goes on and changes no answers.** `--yes` keeps a config's workspaces, keys and start at login; the first-run mark is written before the config; the runner's pid is written as it is spawned, so `cleat stop` finds one whose start was interrupted.
- **The command on the PATH:** bun's installer gets the person's own PATH, and an empty profile when the shell has none, so that it adds its folder. When it didn't, setup shows the line to add.
- **The script** runs from one `main` on its last line, so a cut-off download does nothing; takes bun's installer whole before running it; installs the newest commit by its sha; and refuses to run under sudo.
- **A failure is said once:** what happened and what to do under its step, then the page's short address and the log. The whole link is in the log, and behind the short one where the terminal draws links.
- **Over ssh without a display**, the end gives the `ssh -L` line that reaches the welcome page.

## Why not
- **`--no-sandbox` on Ubuntu**: it works, and takes away what keeps a page from the machine.
- **An AppArmor profile instead of the setuid file**: a file in `/etc` that `cleat uninstall` can't take away without sudo.
- **Light and dark palettes**: asking a terminal for its background is slow or unanswered in many, and wrong in a pipe.
- **Fewer lines still (one for everything)**: a wait of a minute needs to say what it is doing.

# D0094: The install line: one calm line per step, an app that really started, and four questions at most

Date: 2026-12-19. Status: active. No foreman task (asked for in a session by the owner). Builds on D0047 (the script), D0079 and D0085 (the app asks the rest), D0083 (the newest commit by its sha). Amends the output of D0089 and the questions of D0030 and D0091.

## Context
The owner asked for an install flow that is "super seamless" and in the new design. The published line, run for real on a clean Linux home, showed: no moving mark during setup, whose stdin is curl's pipe, so the app's download of over 100 MB was a silent wait; `cleat` not found in a new terminal, though the script said it would be; "App started" when Electron had ended at once (Ubuntu 23.10 and later block its sandbox, or a library is missing); a rerun that dropped workspaces whose folder was away and turned start at login back on; an interrupted install that lost the first run; and every failure said twice, with commands the person didn't have yet.

## Decision
- **Moving is not asking.** `Term.live` (stdout is a terminal) draws the mark; `Term.interactive` (stdin too) asks. The mark is the Ledge in braille, two columns, in the script and in setup alike, still again when the step ends.
- **One line for each thing a person would wonder about:** bun, Cleat, the agent, the app, started. Saving the settings and linking the command are silent unless they fail. One bold line ends it, then what to do next.
- **Colours** are one set of mid-tones (`TONES` in `src/cli/ui.ts`, copied in install.sh, a test keeps them equal), at least 4:1 on white and on the dark ground, because terminals don't reliably say which they are. 24-bit, 256, else the terminal's own 16; none with NO_COLOR or into a pipe. Hotkeys are words, not keycaps.
- **`cleat setup` on a terminal** asks: sign in (only when signed out), folders, permission, and one "Keep these?" for the keys, start at login and plugins. "Change" opens those one by one. The install line asks nothing but, where Linux needs it, unzip's password and the sandbox.
- **The agent:** Claude Code, unless a new config finds it signed out and Codex signed in.
- **Started means it runs.** `startAndWait` waits for the shell's pid; an app that ends is run once more for its words, and the failure names the cause: a missing library, no display, or the sandbox. Cleat never passes `--no-sandbox` for a person's own user.
- **The sandbox is asked for, once** (`src/shell/sandbox.ts`; amended the same day, after the line was run for real on Ubuntu, where every install ended in a command to paste). Chromium's helper, `chrome-sandbox`, must be root's with mode 4755 where the kernel keeps a person's programs from making user namespaces (`apparmor_restrict_unprivileged_userns` 1, `unprivileged_userns_clone` 0, `max_user_namespaces` 0). That is read before the app is started, so no start fails for it and no crash report is left. Setup, `cleat up` (so `cleat update` too, as a new Electron brings a new file) and `cleat shell start` then say in one sentence which file and why, and ask on `/dev/tty`, because the install line's stdin is not the person's. Enter is yes.
  - A yes runs `sudo chown root <file>` and `sudo chmod 4755 <file>`, as argument arrays, and nothing else. The file is the one resolved path inside the app's own folder: a link, a file with a second name, another user's file, or a folder that leads elsewhere is refused, and then no command is offered either. It is looked at again between the two.
  - Without a terminal, without sudo, on a no, or when sudo fails: the app isn't started, and the failure has the two commands.
  - Not asked: as root, with `ELECTRON_DISABLE_SANDBOX` set, or when an AppArmor profile names this Electron.
- **The app follows the port.** The shell's `runnerUrl` is written from the runner that answers, by setup, `up`, `start` and `restart`, and a running app is started again on it. `start` and `restart` leave it alone when the environment gives the runner its own config, data or port.
- **Not signed in is not a fault.** `cleat doctor` shows it as a step still to do, with how, and exits 0.
- **Said right, once:** a home that can't be written to is named before anything is downloaded (`install-home`), a broken config has its path once and the reason in words, and a config's warnings are one line of the list.
- **A rerun goes on and changes no answers.** `--yes` keeps a config's workspaces, keys and start at login; the first-run mark is written before the config; the runner's pid is written as it is spawned, so `cleat stop` finds one whose start was interrupted.
- **The command on the PATH:** bun's installer gets the person's own PATH, and an empty profile when the shell has none, so that it adds its folder. When it didn't, setup shows the line to add.
- **The script** runs from one `main` on its last line, so a cut-off download does nothing; takes bun's installer whole before running it; installs the newest commit by its sha; and refuses to run under sudo.
- **A failure is said once:** what happened and what to do under its step, then the page's short address and the log. The whole link is in the log, and behind the short one where the terminal draws links.
- **Over ssh without a display**, the end gives the `ssh -L` line that reaches the welcome page.

## Why not
- **`--no-sandbox` on Ubuntu**: it works, and takes away what keeps a page from the machine.
- **Only printing the command**: it was the last thing a person read on every stock Ubuntu, and the line had to be run again after it.
- **An AppArmor profile instead of the setuid file**: a file in `/etc` that `cleat uninstall` can't take away without sudo.
- **Light and dark palettes**: asking a terminal for its background is slow or unanswered in many, and wrong in a pipe.
- **Fewer lines still (one for everything)**: a wait of a minute needs to say what it is doing.

The line is checked for real by `.github/workflows/install.yml` (`scripts/install-check.ts`) on GitHub's throwaway Mac and Ubuntu, from nothing and from the version main has: it uses the real home, port 4777 and sudo, so it refuses to run anywhere else.

# D0115: Claude in Chrome follows Claude Code's own setting

Date: 2026-12-21. Status: active.

## Context
A session asked to use Chrome said the Chrome tools weren't there, though the person has Claude in Chrome installed and "Enabled by default" on in Claude Code. Claude Code applies that setting by itself only in the terminal: a session started through the SDK, as the runner starts them, connects Claude in Chrome only when its host passes `--chrome` (or sets `CLAUDE_CODE_ENABLE_CFC=1`). Its IDE hosts read the same setting and connect it themselves.

## Decision
- The runner reads `claudeInChromeDefaultEnabled` from Claude Code's global config (`~/.claude.json`, or `$CLAUDE_CONFIG_DIR/.claude.json`) at every turn, and passes `--chrome` (the SDK's `extraArgs`) when it is `true` (`chromeByDefault()` in `src/runner/agent-claude.ts`).
- Off, missing or unreadable: nothing is passed, as before.
- No Cleat setting: the person turns it on or off where they already do, with `/chrome` in Claude Code.

## Consequences
- Sessions in Cleat get the Chrome tools exactly when the person's terminal sessions do. Claude Code still checks the account and the extension.
- In windows-wsl the runner reads WSL's config, where the setting is usually unset, so nothing changes there.

## Why not
- **Always `--chrome`**: it would override someone who turned it off.
- **`CLAUDE_CODE_ENABLE_CFC=1` in the session's environment**: the same effect, but the session's tools and commands would inherit it too.

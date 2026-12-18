# D0089: A calm installer, and errors with a code and a link

Date: 2026-12-18. Status: active. No foreman task (asked for in a session by the owner). Amends the output of D0026, D0030 and D0047's script; keeps D0074 and D0079.

## Context
The owner, on 2026-12-18: the terminal installer "looks too techy and messy. Make it super clean, inline, with actual good and clear errors if any are encountered. We could utilize custom links: cleat.kaitila.dev/error/ for the full error messages, which could be sent to me or sent to Claude as context for asking 'what's wrong'." Before, `curl … | sh` printed bun's installer and `bun install`'s logs whole, then setup's framed six numbered steps, a check per tool (with Codex's own warnings and temp paths), every path and the runner's log tail, and failures as raw messages (`EEXIST: file already exists, mkdir '…'`) with a retry command.

## Decision
- **One line per step, resolving in place** (spinner, then ✓ ▲ ✗ or –). The install script prints `Installing Cleat`, `✓ bun 1.4.5`, `✓ Cleat downloaded`; what the installers print goes to a temp log. It sets `CLEAT_INSTALLER=1`, so `cleat setup --yes` leaves out its header and its lines follow as one list. Setup checks only what it acts on (Claude Code and its sign-in) in one line; Codex and git are `cleat doctor`'s. With `--yes` nothing is echoed back (workspaces, hotkeys, permissions): the end says it once. Asked on a terminal it keeps clack's frame, without numbered step headings (each question is its own heading). It ends with `Cleat is ready.`, the three hotkeys, the workspaces, `Next` and `Help`.
- **No subprocess noise on the screen.** A step's log lines feed its spinner on a terminal and its failure's details; in a pipe they are not printed (only the end of each step is).
- **Every failure has a code** (a slug: `config-write`, `runner-start`, `install-cleat`; `CODES` in `src/cli/errors.ts` for the CLI, `fail <code>` lines in install.sh), a headline, what happened in plain words (Node's `EACCES`, `ENOTDIR`… become "permission denied (~/x)"), and `Try:` with what to do. Then one link and the local log: `<data>/logs/error-<time>-<code>.log` (the temp folder when that can't be written; the install script's own temp log). No stack traces on the screen.
- **The link: `https://cleat.kaitila.dev/error/<code>#<payload>`.** The payload is in the fragment, which browsers never send, so it reaches no server log. `1.` + base64url of the raw-deflated JSON `{ code, message, step, os, bun, cleat, at, details }` (bun's zlib; the page inflates it with `DecompressionStream("deflate-raw")`); the install script, with no deflate, writes `0.` + base64url of plain text (header lines, a blank line, the log's last 25 lines). The details are cut to their end until the fragment is at most 2000 characters (`MAX_FRAGMENT`). Before encoding, `scrub` writes the home folder as `~`, any other `/Users/<name>` or `/home/<name>` too, the user's name as `<user>`, and tokens, keys, `password=`-style values, JWTs and email addresses as `[hidden]`. The local log keeps the paths (it stays on the machine) but hides the secrets.
- **A terminal that draws OSC 8 links** (iTerm2, WezTerm, Ghostty, kitty, VS Code, Windows Terminal, VTE, Konsole, Warp; `FORCE_HYPERLINK` decides) shows `cleat.kaitila.dev/error/<code>` opening the whole URL. Elsewhere (Apple's Terminal, tmux, a pipe) the URL is printed whole on a line of its own, unwrapped, so it stays one URL to click or copy.
- **The error page** (`site/error/`: `index.html`, `error.js`, `error.css` on `legal.css` and base.css's tokens, `codes.js`, the catalogue): the code's headline, the message, what it means and how to fix it, the details collapsed, and two buttons. The build copies the page to `error/<code>.html` per code, so `/error/<code>` is a page on Cloudflare and GitHub Pages alike; the code is read from the payload first, then the path. The details are only ever set as text.
- **Copy for Claude** copies a ready question: what failed, the facts, the page's explanation and fixes, the details in a code block, and "What's wrong, and how do I fix it?".
- **Send to Arttu is a GitHub issue, not an email.** The repo is public, so no personal address is in the code: the button opens `github.com/kaitila/cleat/issues/new` with the title and body filled in, which the person reads, edits and submits themselves (the page says it is public). Nothing is sent from the page on its own.
- **The same treatment** for `cleat start`, `restart`, `up`, `shell install` and `doctor` (when something needed is missing), and any unexpected throw from a command (`unexpected`, its stack only in the link and the log).
- **The pty script** (`scripts/cli-setup-pty.ts`) uses bun's own pseudo-terminal (`Bun.spawn`'s `terminal`), so it runs on macOS as well as Linux, and also renders `--yes` and a forced failure at 80 and 120 columns.

## Why not
- **A server that stores reports**: a backend to run, and people's logs on it. The fragment needs nothing but a static page.
- **The payload in the query string**: it would be in Cloudflare's and GitHub's logs.
- **Numbers (CLEAT-E012)**: a slug says what it is in the terminal and in the address.
- **An email button**: the address would be in a public repo, and mail goes out without a review step; an issue is reviewed by the person and lands where the work is tracked.

## Risk
- A fragment cut by a terminal or chat app that breaks long lines can't be read; the page says so and the local log has everything.
- `scrub` is patterns: an unusual secret format could slip through. The person sees the details before anything is copied or sent.
- The site must be deployed (`bun scripts/deploy-site.ts`, D0049) for the links to work on cleat.kaitila.dev; GitHub Pages deploys itself on push.

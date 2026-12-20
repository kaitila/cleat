# Security

Cleat starts Claude Code agents that can read and change files and run commands on your computer. This page says what protects that and how to report a problem.

## What cleat does and doesn't do
- **The runner listens on your own machine only.** It binds `127.0.0.1` (port 4777 by default), never `0.0.0.0`, so nothing else on your network can reach it.
- **Every request is checked.** The runner refuses a request whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>`, one whose `Origin` is any other site, and a `POST` or `PUT` that is not `application/json`. This keeps a web page you happen to visit from sending tasks to it, including through DNS rebinding. Its pages refuse to be shown in another site's frame.
- **Agents run as you, with your Claude Code permissions.** Sessions run through the Claude Agent SDK with your own Claude Code login and the workspace's own Claude Code settings (`.claude/settings.json`, `CLAUDE.md`, your allow and deny rules). Cleat adds no permissions of its own.
- **Auto mode by default.** A session runs in Claude Code's `auto` permission mode unless the configuration says `"default"`. In `auto`, Claude Code's classifier allows or denies each tool call; a call it can't decide waits for your Allow or Deny in the chat view, and nothing answers it for you. In `default`, every call that would ask in a terminal waits for you. The configuration accepts only these two: `bypassPermissions`, `acceptEdits` and any other mode are refused when the file is read.
- **Sessions start only in the folders you listed** as workspaces in `~/.config/cleat/config.json`.
- **No Cleat account, no telemetry.** Cleat has no server of its own and sends its makers nothing. The agents talk to Anthropic or OpenAI as they do in a terminal, and Cleat asks Claude for a session's short name. It asks GitHub every few hours whether there is a new version. The Calendar and Codes plugins, once you turn them on and connect them, talk to Google or your mail provider.
- **The Google client in the code is not a leaked secret.** `CLEAT_CLIENT` in `src/runner/google-accounts.ts` is a Desktop app's OAuth client. [Google says](https://developers.google.com/identity/protocols/oauth2) such a client's secret is embedded in the app and not treated as a secret. It opens nobody's data: each person signs in themselves, with PKCE and a redirect to their own machine, and their token stays in a file only they can read.
- **What is kept on disk.** Sessions and their events are stored under `~/.local/share/cleat/`, a folder only your user can open. On Windows a clipboard image is saved as a PNG in `%TEMP%\cleat` for the agent to read. Anything you attach to a task ends up in the session and in the Claude Code transcript.

What it does not protect against: the port asks for no password. Any program on the same machine can talk to the runner, whichever user account it runs under, and so start tasks as you and read your sessions. Don't run Cleat on a computer where you don't trust the other accounts, such as a shared server.

## Reporting a problem
Please don't open a public issue for a security problem. Report it privately through GitHub: on the repository's GitHub page, open **Security**, then **Report a vulnerability**. Say what you found, how to reproduce it, and which version (`git rev-parse HEAD`) and platform you used.

You can expect an answer within a week. A confirmed problem is fixed on `main`, and the advisory is published once the fix is in, with credit to you unless you'd rather not.

Supported: the latest release and the latest commit on `main`. Older versions get no patches: update instead.

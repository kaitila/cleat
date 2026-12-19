# Cleat

Website: <https://cleat.kaitila.dev/>

Hand a task to a Claude Code agent from anywhere on your computer, without opening a terminal.

Press a few keys and a small pop-up appears in the middle of the screen with whatever you just copied already attached: text, or a screenshot. Pick a workspace (a project folder), type what you want done, press Enter, and go back to what you were doing. The agent works in the background. A chat window lists every session and shows the selected one streaming as it works, and when a tool call needs your say it waits there for your Allow or Deny. A small dock at the top of the screen tells you when a session has finished or needs you.

There is also a snip key: the screen freezes, you drag a box around something, and type the task right beside it.

Plugins add tabs to the dock, each with keys of its own if you want them: your calendar for today, a search of your CRM, anything that is a list of rows. A plugin is one TypeScript file; `cleat plugin new <name>` writes one to start from. See [plugins](docs/plugins.md).

<!-- Screenshot to come: docs/images/ will hold one from the browser checks. -->
*What it looks like:* the pop-up is one quiet sheet that opens small and grows as you type or paste: a text field where pasted text and pictures go in at the cursor, with the workspace over it and the agent under it. When the task plainly goes on from an earlier session, it offers that one (⌘K, or Ctrl+K, takes it). Press Enter and it drops into the notch. The chat view is a two-pane window: sessions on the left, and on the right the one you picked: what came of the turn, the files it changed, its steps behind one line, and in one place above the answer field whatever it asks you.

Cleat runs the agents with the [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) you already have, signed in as you, with your own settings and permissions. It is not a hosted service: nothing leaves your machine except what Claude Code itself sends.

## Install
In a terminal (on Windows, a WSL terminal):

```sh
curl -fsSL https://cleat.kaitila.dev/install.sh | sh
```

That is the whole of it. The [script](site/install.sh) installs [bun](https://bun.sh/) if it is missing (and on Debian or Ubuntu the `unzip` its installer needs), then cleat, then `cleat setup --yes`, which installs and starts the app with its defaults. The notch at the top of the screen then opens into the first run: sign in to the agent, pick the folders sessions may run in (from suggestions or a folder picker), link the accounts your plugins use, try the new-task key, Done ([D0085](docs/decisions/D0085-first-run-in-the-island.md)). It asks for the sign-in again at each start while the agent isn't signed in. With bun already there, the same is `bun install -g github:kaitila/cleat && cleat setup`, which asks the same questions in the terminal instead. Cleat comes with everything it runs: Claude Code and Codex come with it, inside the agents' own SDKs, and the tray app's Electron is downloaded by setup. No git, Node or npm is needed. Signing in to the agent is one of its steps; `cleat setup` in a terminal offers to run Claude Code's login there instead. Later, press **Log in** beside it in Settings → Agents (or run `cleat login`, `cleat login codex` for [Codex](docs/agents.md)). Google accounts for Calendar and Codes are linked once in Settings → Accounts → Google (one consent covers both, [D0081](docs/decisions/D0081-google-accounts-in-one-place.md)); a plugin's **Connect** in Settings → Plugins then picks which linked account it uses, and can link one right there. Why it is done this way: [D0045](docs/decisions/D0045-install-with-bun-only.md).

| Platform | Where things run | Before the line |
|---|---|---|
| macOS | Everything on the Mac | Nothing |
| Linux | Everything on the machine | A desktop with a system tray (the script installs `unzip` on Debian and Ubuntu; elsewhere install it first) |
| Windows 10 or 11 | The agents and the runner in WSL 2, the tray app on Windows | WSL 2: `wsl --install` in a terminal run as administrator, restart, open Ubuntu and make its user; then the line in that Ubuntu terminal |

To work on cleat itself, clone it instead: `git clone https://github.com/kaitila/cleat && cd cleat && bun install && bun run setup`.

`setup` walks you through it, then takes a fresh install to a running app:
1. **Sign in**, only when no agent is signed in (Claude Code, or Codex if that is the one you use);
2. **Folders** sessions may run in, from the git repositories and `CLAUDE.md` folders in your home, newest first, or one by its path;
3. **Permission**: auto (recommended: routine tool calls run, the rest ask you) or ask for everything;
4. **Keep these?**: the keys (Ctrl+Alt+Space for a new task, Ctrl+Alt+S for the snip and Ctrl+Alt+J for the chat on Windows and Linux; Cmd+Shift+Space, Cmd+Shift+S and Cmd+Shift+J on a Mac), start at login (on) and plugins (off). **Change** asks for each, and for the workspace the pop-up offers first.

Then it installs the app (the first time, a download of Electron of about 110 MB, from its own release), starts Cleat and opens the pop-up, so you can send a first task. A step that fails says what happened and what to do, with a link to its page at `cleat.kaitila.dev/error/<code>` (the details ride in the link's `#fragment`, never sent to a server) and a full log in the data folder. Running it again goes on from there, and the install line again changes none of your settings ([D0094](docs/decisions/D0094-seamless-install.md)).

On Ubuntu 23.10 and later the app's sandbox is blocked until you allow it: setup asks once, with your password, to let one file (`chrome-sandbox`) run as root. So may `cleat update`, when it brings a new Electron.

Esc or Ctrl+C at any question stops it with nothing written. For scripts: `bun run setup --yes` takes every default, and `--workspace [name=]<folder>` (repeatable), `--hotkey`, `--snip-hotkey`, `--chat-hotkey` (optional), `--permission-mode auto|default`, `--no-login` and `--plugins calendar,codes` (optional; empty for none) give the answers; without a terminal, setup needs `--yes` or all of them. Running `setup` again changes the answers; running plain `cleat` before there is any configuration starts it too. `cleat help` lists every command, and `cleat doctor --json` is the check for scripts.

Then press the keys for a new task anywhere. Every other key is in the dock's and the chat's list: press ? there (away from a text box), or pick Keys in the dock's "…"; Settings lists them too.

## Start at login
`setup` turns it on unless you say no. Change it later with `cleat shell login on` or `off` (`status` says which it is), or with "Start when you log in" in the tray icon's menu. At login the tray app starts, and it starts the runner itself the first time you press the keys or open the chat. On Windows, WSL boots first, so allow a few seconds after signing in.

## Update
Cleat looks for a new version every few hours and asks at the foot of the notch's list when there is one: Update, or Later. Settings → About has the version, Check for updates and the same Update. It installs the release and restarts Cleat; while a task runs it waits for you to press it again ([D0098](docs/decisions/D0098-updates-in-the-app.md)).

In a terminal, for main's newest commit rather than the newest release:
```sh
cleat update
```

It installs main's newest commit from GitHub by its sha, so bun's cache can't hand back an older copy (or, in a clone, runs `git pull` and `bun install`), says which commit it was at and which it installed, then runs `cleat up`, which restarts the runner and the tray app when they are older than the code. A runner with a session still running is kept until the session ends (`cleat restart --force` to stop it anyway).

### Releasing a version
Change `version` in `package.json` in a pull request. When it is merged, `.github/workflows/release.yml` publishes the GitHub release `v<version>` at that commit, and every installed Cleat offers it within a few hours.

## Uninstall
```sh
cleat uninstall
```

It turns start at login off, quits and removes the tray app, stops the runner and takes the `cleat` command off your PATH. Your configuration and your sessions stay, in case you come back; `cleat uninstall --purge` removes them too. Then `bun remove --global cleat` removes the app itself (or delete the folder you cloned). Your Claude Code sessions stay where Claude Code keeps them.

## Where settings live
| What | Where |
|---|---|
| Configuration: workspaces, port, permission mode, the agent (`"claude"` or `"codex"`, see [agents](docs/agents.md)), the theme, and the tray app's keys, dock and start at login (Settings, in the dock's island, edits them) | `~/.config/cleat/config.json` |
| Your plugins, one folder each ([plugins](docs/plugins.md)); turning them on, their keys and options are under `plugins` in the configuration | `~/.config/cleat/plugins/<name>/plugin.ts` |
| Sessions, their events, the runner's log | `~/.local/share/cleat/` |
| Windows: where the tray app finds the runner (`runnerUrl` and `wsl` only) | `%APPDATA%\cleat-shell\settings.json` |
| Windows: the installed tray app | `%LOCALAPPDATA%\cleat\` |

On Windows the first two are inside WSL. `CLEAT_CONFIG`, `CLEAT_DATA_DIR` and `CLEAT_PORT` move the configuration file, the data folder and the port.

A configuration looks like this:

```json
{
  "port": 4777,
  "workspaces": [
    { "name": "website", "path": "~/code/website" },
    { "name": "notes", "path": "~/notes", "permissionMode": "default" }
  ]
}
```

`permissionMode`, at the top or on one workspace, is `"auto"` (the default) or `"default"`. In `auto`, Claude Code's own classifier allows or denies each tool call, and only the calls it can't decide come to you as Allow / Deny cards. In `default`, every call that would ask you in a terminal waits for you in the chat view. No other mode is accepted: cleat never skips permissions. See [D0012](docs/decisions/D0012-auto-mode.md).

## Sessions and the terminal
Sessions sync with Claude Code both ways ([D0015](docs/decisions/D0015-transcript-sync.md)), and Codex threads started in a workspace's folder (`codex`, `codex exec`) show up too, read from `~/.codex/sessions` ([D0031](docs/decisions/D0031-codex-transcript-sync.md)). A session you start with `claude` in a workspace's folder shows up in cleat within a few seconds, and cleat's sessions show up in `claude --resume` by their title. If a terminal wrote to a session in the last two minutes, a reply from cleat asks before sending, so two programs don't write to one conversation at once.

## Commands
| Command | What it does |
|---|---|
| `cleat setup [--yes]` | Check requirements, ask for workspaces and keys, install and start everything. With `--yes` it asks nothing (but the sandbox, on Ubuntu); on a new config the app's first run, in the notch, asks the rest |
| `cleat up`, or `cleat` alone | Start the runner and the tray app, installing or updating the tray app if needed |
| `cleat login [claude\|codex]` | Log the agent in: Claude Code's own login, or Codex's |
| `cleat update` | Get the newest version, then `up` (`--to <version>`: that release) |
| `cleat start` / `stop` / `restart [--force]` | The runner alone |
| `cleat status` | Whether the runner runs (exit code 0 when it does, 1 when not) |
| `cleat logs` | The end of the runner's log |
| `cleat shell install` / `start` / `stop` | The tray app: install or update it, start it, quit it |
| `cleat shell login on` / `off` / `status` | Start the tray app at login |
| `cleat plugin new <name>` | Write a plugin to start from, beside the configuration, and have a running runner load it ([plugins](docs/plugins.md)) |
| `cleat uninstall [--purge]` | Remove everything `setup` set up |
| `cleat help` | The list of commands |

Without the tray app, the chat view is a web page at `http://127.0.0.1:4777/`.

## How it is built
- **Runner** (`src/runner/`, bun and TypeScript): a small server on `127.0.0.1:4777` that starts and resumes Claude Code sessions through the Claude Agent SDK, or OpenAI Codex sessions through the Codex SDK ([agents](docs/agents.md)), streams their events over a WebSocket and stores session metadata. On Windows it runs in WSL.
- **Pages** (`src/web/`): the pop-up (`/prompt`), the chat view (`/`) and the dock, plain HTML, CSS and JavaScript served by the runner.
- **Tray app** (`shell/`, Electron and TypeScript): the tray icon, the global keys, the pop-up, the snip, the dock and start at login.
- **Plugins** (`plugins/`, and yours beside the configuration): tabs in the dock, loaded by the runner; the API is `src/plugin.ts` ([plugins](docs/plugins.md)).

How the parts talk: [protocol](docs/protocol.md). The tray app in detail: [the Windows shell](docs/windows-shell.md). Why it is built this way: [decisions](docs/decisions/README.md). Security: [SECURITY.md](SECURITY.md).

## Contributing
`bun run check` runs the typecheck and the tests; CI runs the same. `bun run dev` runs the runner in the foreground and restarts it on change. The tests use a fake agent, so they need no Claude Code login. The project's working rules are in [AGENTS.md](AGENTS.md).

## License
[MIT](LICENSE)

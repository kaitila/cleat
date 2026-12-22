# D0136: Adding a workspace in one step

Date: 2026-12-22. Status: active.

## Why
Outside setup and the first run, adding a workspace meant opening Settings → Workspaces, pressing Add workspace and typing a name and a whole path by hand. The owner asked for an easier way to add one.

## Decision
- **`cleat add [[name=]<folder>]`** (`src/cli/add.ts`). The folder defaults to the working folder, so `cd ~/code/web && cleat add` is all of it. It is named after the folder (`-2`, `-3` when taken, as setup names them), or `name=` names it, the same word as setup's `--workspace`. A folder that is a workspace already is said, not added again.
- **A running runner takes it through `PUT /api/settings`**: the same check, write and `settings` message as a change in Settings, so the pop-up has it at once. With no runner it is written to the config file after the same check (`validateSettings`); the runner reads it when it starts. With no config yet it refuses and points to `cleat setup`: a config written here would make plain `cleat` skip setup.
- **Settings' Add workspace opens the OS's folder dialog** when the shell offers one: the first run's `pickFolder` (D0079), shared through `dock.js`. The folder is named after itself and saved at once; the name field is focused, to rename it. A folder that is a workspace already is focused, not added. **Type a path** beside it keeps the old blank row, for a folder the dialog can't give (on Windows, one outside the drives and Cleat's WSL distribution). In a browser there is no dialog: Add workspace is the blank row, as before.

## Not done
- Adding from the pop-up: it is for firing a task, and a folder dialog there would take the focus from the text.

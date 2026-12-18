# D0091: Plugins are offered in the first run, and in `cleat setup`

Date: 2026-12-18. Status: active. Builds on D0085 (the first run in the island), D0081 and D0082 (one Google consent under Accounts), D0057 (plugins), D0030 and D0079 (`cleat setup`). Amends D0085's "Dock tabs are no step". Amended by [D0094](D0094-seamless-install.md): the Plugins question in `cleat setup`, now behind "Change".

## Context
The built-in plugins (Calendar, Codes) are off by default, and the first run showed Accounts only when a plugin that is on uses one. So a new person never saw Accounts, was never told plugins exist, and the setup's last line promised "accounts" that never came. A UX pass over the first ten minutes (install line → first run → Settings → linking an account) found, besides that: Settings → Plugins described an off built-in only as "Built in"; Done said "You're set." after Sign in → Later, while sessions would fail; Workspaces' Continue with none on led to a pop-up that says to add one; `cleat setup` on a terminal clears the first-run mark, so a person who set up there never saw a plugin at all.

## Decision
- **Where: the first run in the island**, with `cleat setup` on a terminal offering the switches only. Linking an account is an OAuth page in the browser: the island already runs every sign-in in its row (D0077, D0085), links one Google account for every plugin that is on in one consent (D0081), and now steps aside while the page is open (D0090). The terminal can't do that as well: `cleat plugin login <id>` links only that plugin's scopes, and on windows-wsl the browser is another OS's.
- **A Plugins step**, between Workspaces and Accounts (`firstSteps`, `pluginChoices` in `welcome-model.js`): "Add to the notch", every plugin that loaded and has a tab, each its name, its one line and a switch (`PUT /api/plugins/:id`), all off for a new config, one primary Continue and no Skip (with switches they would mean the same). Turning one on that uses an account makes Accounts the next step, so the person links right there; Accounts after the switches means one consent covers all of them.
- **Plugins say what they give**: `PluginDefinition.about` (at most 80 characters) and `PluginInfo.about` (null without one). Calendar: "Today's meetings, from your Google Calendar"; Codes: "Sign-in codes from your inbox, read-only, ready to copy". Settings → Plugins shows it in place of "Built in", so a plugin is discoverable later too.
- **Done says what was deferred** (`doneWords`): "Almost set." with the agent's sign-in or a plugin's account still to do and where (Settings → Accounts), else "You're set."; and always "More tabs for the notch: Settings → Plugins". It stays twice as long when there is something to read.
- **Workspaces with none on** says "Continue without one".
- **`cleat setup` on a terminal** asks one more question after Start at login, Plugins (`src/cli/setup-plugins.ts`): a multiselect of the built-in plugins with their lines, the config's state as the default; the summary's Accounts line names the ones turned on that need an account and where to link it (Settings → Accounts, or the runner's /settings, or `cleat plugin login <id>`). `--plugins calendar,codes` answers it for a script (empty for none); it isn't required without a terminal, and left out the plugins stay as they are. `--yes` (the install line) asks nothing and changes nothing: the first run offers them.

## Why not
- **Plugins on by default**: a Google consent nobody asked for, and tabs that say "Needs a Google account" on a first look.
- **Linking accounts in the terminal during setup**: one consent per plugin, and the browser on the wrong machine for windows-wsl; the island does it better a minute later.
- **Plugins after Accounts, or Accounts listing every plugin's account whether on or off**: linking before choosing asks Google for scopes of plugins the person may not want.
- **A Skip beside Continue**: ambiguous next to switches ("does Skip undo them?").

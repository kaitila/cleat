# D0114: The public app ships no plugins and no Google client

Date: 2026-12-20. Status: active. Supersedes D0078 (Cleat's own OAuth client) and the built-in Calendar and Codes of D0059 and D0076. D0057's plugins and D0081's Google accounts stay.

## Context
Calendar and Codes signed in with an OAuth client in this repo, in a Google Cloud project that isn't verified. Google lets at most 100 people use such a client over its life, shows them a warning, and asks for a review of `gmail.readonly` and `calendar.readonly` before more. The first public version doesn't need either plugin, and the owner asked on 2026-12-20 for it to go out without them while keeping them on their own machine.

## Decision
- **`plugins/` is gone from the repo**, with the two plugins' tests and docs. The loader still reads that folder if it is there; with none, setup and the first run leave their Plugins step out.
- **The owner's two are plugins of their own**, beside the config file, as anyone's are.
- **`CLEAT_CLIENT` is gone.** Linking a Google account asks for the person's own Desktop client and offers the one used before. A grant carries its client, so accounts linked before keep working.
- **Settings shows Google only when it is used**: while a plugin that is on declares Google scopes, or an account is linked.
- `GoogleAccount.ownClient` is gone from the protocol: every client is the person's own.

## Consequences
- Someone who had Calendar or Codes on loses the tab with this update. They can copy the plugin from v0.2.0 into their own plugins folder.
- The old client is still in the git history and in v0.2.0. A Desktop client's secret is no secret by Google's rules, and it opens nobody's data.

## Why not
- **A switch that hides them**: the code and the client would still ship to everyone, since the app installs from this repo.
- **Taking the Google accounts out of the runner too**: the owner's plugins use them, and anyone's can.

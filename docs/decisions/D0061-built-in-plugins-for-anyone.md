# D0061: Built-in plugins are only ones anyone can use

Date: 2026-11-30. Status: active. Task T-0019. Amends D0057.

## Context
D0057 shipped two built-in plugins, and one was for a private system that only the owner can use. This repo is public, so its code and its tests were too. On 2026-11-30 the owner asked for that plugin to be neither public nor built in.

## Decision
- **A built-in plugin (`plugins/`) is one anyone can use** with an account they can get themselves. Calendar is the only one.
- **A plugin for a person's or a company's own system stays beside the config file** (`~/.config/cleat/plugins/<id>/plugin.ts`), outside the repo. It can do all that a built-in one can, `login` included, and takes the place of a built-in one with the same id.
- **Nothing about such a system goes into this repo**: not its tools, fields, addresses or how to sign in to it, in code, tests, docs, commits or PRs. What such a plugin needs from Cleat is built as a general feature, and tests and examples use made-up plugins.
- The owner's plugin was moved beside their config file, and was removed here with its tests and docs.

## Alternatives
- **Keeping it built in but off by default**, as before: off or not, its code is still public.
- **Making the repo private**: the install line fetches Cleat from this repo (D0045), so it would stop working for everyone else.

## Risk
- The removed plugin is still in the git history. Rewriting published history changes every later commit and can't reach copies made before, so that is the owner's decision.
- A personal plugin isn't covered by this repo's tests, so a change to the plugin API can break it. Settings then says why it can't be loaded.

# D0069: Live plugin searches that keep their answer, a find field that resets, and details as a card

Date: 2026-12-04. Status: active. Extends D0057 (plugins), D0062 (rows that open) and D0068 (avatars, groups).

## Context
The owner found a people plugin's tab unfinished: the find field kept its words forever, every search needed Enter, and an opened person read as a long flat list ("not sleek", "slapped on top"), with its only link at the very bottom. They asked for it to follow Cleat's design language, read easily with a clear hierarchy, and open the person's page in the plugin's own app.

## Decision
- **Live searches keep their answer.** While a search runs, the last answer stays and the status says "Searching…" (the list is `aria-busy`), so the list doesn't blink empty at every key. The live delay is 200 ms. Each search has a ticket, so a stopped search of the same words is not taken for the one that replaced it.
- **Enter is told to the plugin.** `POST /api/plugins/:id/search` takes `submitted`, and `search.run(query, ctx, how)` gets `how.submitted`. A live search runs again on Enter with it. A plugin that is cheap for a name but slow for a description (an agent through a connector) can search as the person types and keep the slow way for Enter, answering a live search with a `note` that says so.
- **The find field resets.** Esc empties it (a second Esc puts the dock away, as before). Once the dock has been away 10 seconds (`RESET_AFTER_MS`) every search is forgotten, so a plugin's hotkey opens a fresh field; a moment away (the pointer slipping off) keeps it.
- **Details are a card.** An opened row is one card on `--surface` with a `--line` hairline. The row's name is its title (`--text-l`, semibold), the headline under it. The links and Ask come first, right under the head, since opening the record elsewhere is the most common next step. Groups get a `.label` caption and space between them, with no rules. `peopleGroup` puts the people inside a group, after its fields (a relationship's people with the relationship), instead of after everything. Copy shows on its line under the pointer or the keyboard.

## Alternatives
- **Always search live, including descriptions**: a connector search is seconds and a model's turn; running one at every pause in typing would cost a lot and race itself.
- **Reset the field every time the dock closes**: the dock closes when the pointer leaves it, so a slip would lose the search.
- **A layout per plugin for a profile**: against D0057's rule that plugins give data and the dock draws it.

## Risk
- A plugin written for the old `run(query, ctx)` still works (the third argument is extra), but a live one that calls a tool will now be called on Enter twice for the same words: once as the person stopped typing and once submitted.

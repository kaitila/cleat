# D0065: Settings is calm rows, with words only where they prevent a mistake

Date: 2026-12-02. Status: active. Changes D0018's page layout, D0046's keys card and D0063's plugin line and notch map.

## Context
On 2026-12-02 the owner found the settings page over-explained: a paragraph under nearly every row, ten sections (several holding one row), a theme preview grid, a read-only keys card, the notch's sides with dashed arrows and captions, and every status line saying what it needs even when it was fine. He asked for it to be as clean as Notion.

## Decision
- **Seven sections, each a card of rows**: General (theme, dock, start at login), Agents (default agent, permissions, each agent's line), Workspaces, Shortcuts, Plugins, Notch, Status (what doctor checks, then version and port). Name on the left, control on the right; no sub-titles.
- **A muted line only where a person would otherwise go wrong**: the Codex line under Permissions (Codex never asks: Auto lets it edit, Ask keeps it read-only), the first workspace being the pop-up's default, the notch's one line, a plugin that can't load, and a status line that isn't fine. Everything else has no line.
- **Status lines that are fine show their name and state only**; what to do appears when a line is missing or off (`data-tone`).
- **The theme is a three-way segmented control**; the preview grid is gone.
- **The pages' keys are one row, "Keys inside the app", that opens** (a `<details>`), not a card of their own.
- **Plugins**: Reload is a small icon in the section's header; a row's line is "Built in", why it can't load, or nothing (`pluginLine`); the hotkey row is just "Hotkey".
- **The notch's sides** are the screen's top edge, the notch, and a named select left of, right of and below it. Pointing at or focusing a side lights the notch's edge on that side; no arrows or labels in the picture.
- **A workspace's folder says "Not found" only when it is missing**; a found folder says nothing.

## Alternatives
- **Keep the help lines but shorten them:** still a line under every row, which is the noise the owner named.
- **Tooltips for every explanation:** hidden help that nobody hovers for; the few lines that matter stay visible.

## Risk
- Someone new may not know what a setting does from its name alone; the names were chosen to say it, and the one setting that surprises people (Codex under Auto) keeps its line.

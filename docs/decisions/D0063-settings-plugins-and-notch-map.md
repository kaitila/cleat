# D0063: Settings lists plugins as rows that open, with a filter, and draws the notch's sides as a map

Date: 2026-12-02. Status: active. Extends D0057 and D0060.

## Context
The owner, on 2026-12-02: "for the settings page and the plugins, make it a bit more modular, for example if you had a ton of plugins, and also make the section where you config the view on each hover direction more like a visualized notch where you see what it actually means for each direction, kinda like configuring multiple monitors for a PC."

Settings → Plugins drew every plugin with its switch, a line listing every tool it uses, and its hotkey's row under it: two rows per plugin, so twenty plugins were a long wall. The notch's sides (D0060) were three selects in a list, "From the left", "From the right", "From below", which say nothing about where those sides are.

## Decision
**A plugin is one row that opens.** The row is the plugin's name, a short line (built in or yours, and whether it is a tab; or why it can't be loaded, in red), its hotkey's keycaps when it has one, and its switch. The name is a button with a chevron (`aria-expanded`, `aria-controls`) that opens the row to what the plugin uses and its hotkey's row. Every row starts closed. An opened row stays open over a new list (a switch, a saved hotkey, a reload), and the control that had the focus keeps it. One that can't be loaded has nothing to open, and its switch is off and disabled.
- **A filter from six plugins on** (`FILTER_FROM`): a search field over the list, matching every word against the title, the id and the tools in words, with a count beside it ("20 plugins, 13 on", "3 of 20"). Esc empties it. Below six, the list is short enough without one.
- The list keeps the runner's order. The logic that can be tested without a page is exported from `settings-plugins.js` (`pluginLine`, `pluginUses`, `matchesFilter`, `pluginCount`).

**The notch's sides are a map**, like arranging displays: a frame for the top of the screen, the notch (in `--notch` black) hanging from its top edge, and a tile on each side it can be entered from: left of it, right of it, below it. A dashed line with an arrowhead runs from each tile to the notch. Each tile is a `<label>` around the side's real `<select>` (`data-field="notchSides.left"` and the others, unchanged), so saving, the errors under the map (`data-error-for`) and the keys are as before. A click anywhere on a tile opens its select's list (`showPicker()`). Hovering or focusing a tile lights its line and the notch's edge on that side in the accent; a tile that opens a plugin is drawn with a stronger hairline than one left on Sessions.

## Alternatives
- **Paging or a scrolling box for the plugins**: hides plugins without saying which. Rows that open keep every name in view.
- **Grouping the plugins (built in, yours, off)**: with few built-in plugins (D0061) it would be one big group; the filter does more.
- **Tiles as plain buttons with a custom popover**: the page would redo what the select already does for the keys and a screen reader, and `data-field` would need a new home.
- **Dragging plugins onto the sides**: closer to a displays pane, but a drag needs a keyboard way too, and a select is already one.

## Risk
- `:has()` draws the lit side. A browser without it shows the map without the light; the choice still works.
- A tile's select is narrow on a phone-width window (400px): long plugin names end in "…", as in any select.

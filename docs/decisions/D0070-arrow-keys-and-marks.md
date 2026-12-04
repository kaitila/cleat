# D0070: Arrow keys through a plugin's rows, and marks instead of words

Date: 2026-12-04. Status: active. Extends D0057 (plugins), D0062 (rows that open), D0068 (avatars) and D0069 (live search, details as a card).

## Context
The owner wanted to move through a people plugin's results with the arrow keys, and an opened person's warmth and contact shown as icons rather than spelled out: "dont explain overly". A plugin could only give text, so a relationship read as "strong · last 3 Nov 2026 · connected · 14 emails, 3 meetings".

## Decision
- **Arrow keys pick, the keyboard stays in the find field.** Down and Up move a highlight (`--selected`, `aria-activedescendant` on the field) through the rows that open or link; Enter opens the picked row instead of searching; typing lets the pick go; Esc closes an open row, then lets the pick go, then empties the field. With the keyboard on a row itself (after Esc closed it), the arrows move the focus between rows, and Up from the first goes back to the field. Opening never follows the highlight: a plugin's details may cost a lookup each time.
- **Marks.** A row, a details field and a person can have `badges` (a tab icon and a short count, at most four) and a `strength` (four rising bars, 0 to 4 lit in the accent). Each has a required `label`, its tooltip and accessible name, so the words are there on demand and not on the line. Three icons join the tab icons for them: `message`, `phone` and `link` (line glyphs, never a product's logo).

## Alternatives
- **Moving the focus to the rows on Down**: typing would then go nowhere until the person went back to the field; a highlight keeps search and pick in one place, as launchers do.
- **Emoji or text symbols for marks**: they don't follow the theme, differ by platform, and aren't the app's glyphs.
- **A numeric meter for strength**: a score's exact number is rarely what matters at a glance; the label carries it.

## Risk
- A mark without its words on screen relies on its tooltip; a plugin should keep the essential fact (a date, a name) as text.

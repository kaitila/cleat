# D0060: Plugins can give a timeline, and each side of the notch opens its own tab

Date: 2026-11-30. Status: active. Task T-0017. Extends D0057; changes what Calendar (D0059) shows.

## Context
The owner, on 2026-11-30: "make the calendar like a normal calendar view with the bars and stuff so you actually get the idea of the day's flow. also make the event clickable so that they expand and show participants, info, etc... only show today. then also this goes for the whole plugin system, but make it so that you can assign which plugin / the normal chat view opens, depending on which side you enter the notch from".

A plugin could only give rows (D0057), which don't show how long an event lasts, what overlaps or where the gaps are. The dock opened on Sessions every time.

## Decision
**A timeline is data, like rows.** A view may have a `timeline`: a start and an end, a time zone, and events with what they expand to (fields, people, text, links, a task). Any plugin can give one. The runner checks it and cuts it to size, and the dock draws it (`src/web/timeline.js`). Plugins still give no HTML, and everything reaches the page as text.
- Times are instants with an offset. The page places events by the time since the timeline's start, so a day when the clocks change is drawn as long as it is.
- Events that overlap, directly or through others, form a group that shares the width, each in the first free column. A short event counts as half an hour, so its title fits and nothing is drawn over it.
- The page tells what is over or on now, since a kept view may be minutes old. A plugin says only what time can't (`tone: "muted"`).
- The hours shown are 08:00 to 18:00, more when an event or now is outside them, scrolled to an hour before now.
- The line at now is behind the bars. Drawn over them, it struck through the title of the event on now.
- An event's own bar grows into its details, over its neighbours. It stays the same element, so it keeps the focus. Esc closes it before it closes the dock.
- The dock draws a view again only when it has changed. It used to on every 30-second tick, which would have dropped the focus. A changed view keeps the open event, the focus on an event and the scroll position.

**Calendar** gives only today, with no rows. An event over midnight is cut to today and says its real times, and one that covers the whole day is all day. Google's HTML descriptions become plain text.

**`notchSides`** in the settings gives left, right and below each the sessions or a plugin, all sessions by default, so nothing changes until the person picks.
- The side is the edge that the pointer's way in crosses, from its last point outside to its first point inside. A notch is about 30px tall, and a fast pointer's first point inside can be anywhere in it.
- Without a point outside from the last second, it is the nearest edge. That is always so on Linux, where Electron doesn't forward moves outside the island.
- The page has both points already, so the shell and its bridge are unchanged.
- A peek opens on its session whatever the side, since its news is why the person goes there. A side whose plugin is off or gone opens the sessions, and keeps its choice for when the plugin is back.
- It is its own key and not part of `shell`, which the shell writes whole. A PUT without it keeps the current one, as for `agent`. A bad side in the file is read as the sessions, so it doesn't keep the runner from starting, but a PUT with one is refused.

## Alternatives
- **Letting Calendar draw itself (HTML from a plugin)**: any plugin could then run script in the dock, and each would look different.
- **Details in a panel beside or under the day**: the dock is 460px wide and at most 480px tall, so the day would be cut to a strip.
- **The half of the notch the pointer is on**: simpler, but coming from below would always count as left or right, and fast moves would pick the wrong one.
- **Working out the side in the shell**: it looks at the cursor only every 20 to 120 ms, and it would need a change to the bridge.

## Risk
- A diagonal move near a lower corner can count as the side or as below, whichever edge it crosses. The tabs are one click away.
- Today's events come from at most 250 around today per calendar, as before (D0059).

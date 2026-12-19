# D0102: The landing page is a gallery

Date: 2026-12-19. Status: active. No foreman task (asked for in a session by the owner). Changes the landing page of [D0092](D0092-calm-landing-and-brand-page.md): its one screen is now the first of six.

## Context
The owner likes the landing page, and asked to "use all of the rendered objects to create an art gallery-style vibe" with "super smooth, heavy-scrolling", the brand page's line that shows where you are, and the background colours fading or the images scrolling: "Try a few and see what you like."

## Decision
- **Six rooms, one work each, from daylight to night**: silver, porcelain, sea glass, ash, stone, still water. The first is the page as it was, less its two lines under the tagline, which the other rooms now say. Each of the others has a title, one line about what Cleat does, and the work's name at the foot. The last says what the app says when all is calm, "Nothing needs you", with the install line again and the links.
- **One work at a time.** Scrolling, a work sinks into a wall of its own ground's tone, the wall turns into the next one's, and the next work surfaces. Between two there is a moment of bare wall. `site/gallery.js` has the sums and their timing, pure and tested.
- **The brand page's scroll, heavier.** Its controller is now `site/brand/scroll.js`, used by both pages; the landing page gives it more mass. A push is a room, and it always lands on a whole one. The pictures stand still and only fade, grow a little and drift; the words move at about half the page's speed.
- **The line on the right** is the brand page's: a lead sinks along it, and pointing at it names the rooms.
- **The first room says there is more** (the owner: "they might not actually realize that they can even scroll further"): "Scroll" at its foot, a link to the next room, beside a short line whose lead sinks once as the page opens, and again every 14 seconds until someone has gone on.
- **A touch screen scrolled itself** and snapped to rooms, with the same light, until [D0112](D0112-a-finger-has-the-weight-too.md) gave a finger the same weight. A window too short for the words scrolls by itself. Held upright, the words are above and a square cut of the picture is below.
- **Without a script, and under reduced motion**, the rooms are plain pictures one after another: nothing is fixed, faded or hidden.

## Alternatives
Three were built and compared as filmstrips, on the same scroll:
- The hang: framed works scrolling past on a wall that changes colour. The most literal gallery, but the frames crop the objects and make them small.
- The curtain: full pictures sliding over one another. Halfway it is two unrelated pictures with a hard edge between them.
- A plain dissolve, the first try at the one chosen: two objects seen through each other halfway.

## Risk
- The page loads about 1.4 MB of pictures, where it loaded 0.2. The first one comes first.
- The links, the privacy policy's among them, are in the last room, no longer on the first screen.

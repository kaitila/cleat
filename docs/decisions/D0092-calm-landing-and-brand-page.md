# D0092: The landing page is the brand deck's cover, and /brand/ is the deck

Date: 2026-12-18. Status: active. No foreman task (asked for in a session by the owner). Supersedes [D0041](D0041-landing-page-one-screen.md) and [D0052](D0052-landing-one-screen-hopping-mark.md) for the landing page. The address and the install line stay as in [D0049](D0049-landing-page-on-kaitila-dev.md).

## Context
The owner, on 2026-12-18: "make a new version of the landing page. Then, in addition to the landing page, let's make a subpage with this deck, the dynamic deck, but as an easy way to view it or a nice way to view the brand. Keep the landing page again super minimal, but use these assets and this style to create it."

The deck is sixteen slides of 1920 by 1080, live in HTML and CSS: the language, the states, the palette ("calm water"), type, motion, icons, the screens and the 3D art.

## Decision
- **The landing page is the deck's cover.** Three silver rings on pale plaster, the living mark, the name, "Claude Code and Codex, from the notch", one more line, the install line with Copy on a hairline, the platforms, and six links. One screen; a window too short for it scrolls rather than cutting words off.
- **The live notch is gone from it.** It was the page's one object; the rings are now, and two would compete. The brand page shows the notch at work (slides 2 and 10). The list of keys is gone too: the app teaches its keys (the first run, and ? anywhere).
- **The living mark dives once and rests.** It dives again about every 14 seconds, when pointed at, and when the line is copied. `site/mark.css` has it for both pages.
- **`/brand/` is the deck as one page.** Slides are scaled to the window (`--k`, set before the first paint). At the top right the mark leads home, and a line hangs from it with a lead that sinks as you read down; pointing at the line names the slides and a click goes there. Left and Right step through; every other key and the wheel are the browser's own, with no scroll snapping. A slide starts when a third of it shows and holds still off screen.
- **A phone gets its own layout**, not a shrunk slide: `brand/phone.css` sets the same slides on a canvas 780 wide. Words flow down the page; the screens keep the part that carries the point (the sheet without its list).
- **Reduced motion**: every slide at rest. The notch, the pop-up and the asking slides tell a story, so they stop at its telling moment (the list open, the task typed, the question asked).
- **The website's palette and sizes are `site/tokens.css`**, loaded after base.css. It gives base.css's own names the calm-water values, so the privacy policy, the terms and the error pages follow without a style of their own. It is the one file under `site/` with raw colours. The app's base.css is unchanged. The brand page does without base.css, whose component classes would catch the slides'; the build writes `fonts.css`, base.css's font faces alone, for it.
- **Pictures** are JPEGs in `site/img/`, made from the renders by `bun scripts/site-art.ts <folder>`. The grounds are so smooth that a plain JPEG or WebP shows steps in them, so a grain too fine to see goes on first. Upright screens get a cut of their own.
- The error page's code moved under its title: no small label above a big one.

## Placeholders
Slides 14 and 15 use preview renders of the glass, the ash, the porcelain and the stone. They are marked `data-placeholder` in `site/brand/index.html` and "preview render" on the slide, and the build names them. When a finished render is in: run `scripts/site-art.ts`, take the attribute off, and put the slide's corner back to "Art".

## Alternatives
- Keeping a smaller notch at the top of the landing page: a black tab over the calmest part of the picture, for something the words already say.
- Scroll snapping between slides: it fights the wheel, and slides are taller than some windows.
- The palette in the app's base.css: the app doesn't have it yet, and its design tests hold its own.

## Risk
- A visitor sees no screen of the app before the brand page.
- The slides use CSS `zoom`, which Firefox has from version 126. Without JavaScript they are drawn at 1920 wide.

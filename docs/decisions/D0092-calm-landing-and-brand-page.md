# D0092: The landing page is the brand deck's cover, and /brand/ is the deck

Date: 2026-12-18. Status: active; its landing page became a gallery in [D0102](D0102-landing-page-gallery.md), with this one as the first room. No foreman task (asked for in a session by the owner). Supersedes [D0041](D0041-landing-page-one-screen.md) and [D0052](D0052-landing-one-screen-hopping-mark.md) for the landing page. The address and the install line stay as in [D0049](D0049-landing-page-on-kaitila-dev.md).

## Context
The owner, on 2026-12-18: "make a new version of the landing page. Then, in addition to the landing page, let's make a subpage with this deck, the dynamic deck, but as an easy way to view it or a nice way to view the brand. Keep the landing page again super minimal, but use these assets and this style to create it."

The deck is sixteen slides of 1920 by 1080, live in HTML and CSS: the language, the states, the palette ("calm water"), type, motion, icons, the screens and the 3D art.

## Decision
- **The landing page is the deck's cover.** Three silver rings on pale plaster, the living mark, the name, "Claude Code and Codex, from the notch", one more line, the install line with Copy on a hairline, the platforms, and six links. One screen; a window too short for it scrolls rather than cutting words off.
- **The live notch is gone from it.** It was the page's one object; the rings are now, and two would compete. The brand page shows the notch at work (slides 2 and 10). The list of keys is gone too: the app teaches its keys (the first run, and ? anywhere).
- **The living mark dives once and rests.** It dives again about every 14 seconds, when pointed at, and when the line is copied. `site/mark.css` has it for both pages.
- **The landing page notices the pointer** (`site/lean.js`; asked for by the owner: "very subtle but playful"). The dot leans toward it on a soft spring, at most 6 of the mark's 120 units, and passes its place once when let go. Come near and the ledge swells up to the dot, and the two join in a brief neck; it sinks back once the pointer is still. The rings drift up to 14 pixels against the pointer, far behind it. Nothing follows the pointer. The lean uses the `translate` property and the dive uses `transform`, so they add up and never fight; a dive has the dot to itself. Only for a mouse, never under reduced motion, in one frame loop that stops at rest.
- **`/brand/` is the deck as one page.** Each slide is exactly the window: the drawing is scaled to fit whole (`--k`, set before the first paint by `fit.js`), and its ground and full-bleed pictures fill what is left over (`--ox`, `--oy`), so there are no bars and nothing is cut at any shape. The way back to the landing page is on the last slide and on the mark. At the top right the mark leads home, and a line hangs from it with a lead that sinks as you read down; pointing at the line names the slides and a click goes there. A slide starts as it lands and holds still off screen.
- **The page scrolls like something heavy, and always lands on a whole slide** (the owner: "make the mouse scroll carry momentum and feel a bit heavier ... so that it eases always so that the slide fits the screen"). `brand/glide.js` is the motion, pure and tested (`test/glide.test.ts`), with its numbers named at the top; `brand.js` applies it to the real scroll position, so the scrollbar, links, find and Tab still work, and anything they move settles on the nearest slide.
  - The page is a mass on a critically damped spring; a push moves what the spring hangs from. So it starts slowly, carries and lands with no bounce.
  - One push is one slide. Under 40 pixels it only leans and settles back; a long hard flick carries up to three.
  - A trackpad sends about a second of fading events after the fingers lift. Once a push has faded they count for nothing, and only strength that rises again, a pause or a turn is a new push. A new push is taken at once, mid-glide too: there is no lock-out.
  - The arrows, Page Up and Down, Space, Home and End move by slides with the same weight. Ctrl and the wheel still zoom.
  - Reduced motion keeps the browser's own scrolling. A finger has the same weight as the wheel since [D0112](D0112-a-finger-has-the-weight-too.md); before it, phones and touch screens kept the browser's, snapped by CSS on the large ones.
- **A phone gets its own layout**, not a shrunk slide: `brand/phone.css` sets the same slides on a canvas 780 wide. Words flow down the page; the screens keep the part that carries the point (the sheet without its list).
- **Reduced motion**: every slide at rest. The notch, the pop-up and the asking slides tell a story, so they stop at its telling moment (the list open, the task typed, the question asked).
- **The website's palette and sizes are `site/tokens.css`**, loaded after base.css. It gives base.css's own names the calm-water values, so the privacy policy, the terms and the error pages follow without a style of their own. It is the one file under `site/` with raw colours. The app's base.css is unchanged. The brand page does without base.css, whose component classes would catch the slides'; the build writes `fonts.css`, base.css's font faces alone, for it.
- **Pictures** are JPEGs in `site/img/`, made from the renders by `bun scripts/site-art.ts <folder>`. The grounds are so smooth that a plain JPEG or WebP shows steps in them, so a grain too fine to see goes on first. Upright screens get a cut of their own.
- The error page's code moved under its title: no small label above a big one.

## Placeholders
None now: every picture is a finished render. One that isn't is marked `data-placeholder` in `site/brand/index.html` and "preview render" on its slide, and the build names it. When its render is in: run `scripts/site-art.ts`, take the attribute off, and put the slide's corner back to "Art".

## Alternatives
- Keeping a smaller notch at the top of the landing page: a black tab over the calmest part of the picture, for something the words already say.
- CSS scroll snapping on a desktop: each browser has its own curve, none feels heavy, and it can't tell a new push from inertia. Ignoring the wheel while a slide glides is the usual way round that, and it feels broken to anyone in a hurry.
- The palette in the app's base.css: the app doesn't have it yet, and its design tests hold its own.

## Risk
- Telling inertia from a new push is a judgement on the strength of the events. It is tested with made-up swipes, not recordings of every trackpad.
- A visitor sees no screen of the app before the brand page.
- The slides use CSS `zoom`, which Firefox has from version 126. Without JavaScript they are drawn at 1920 wide.

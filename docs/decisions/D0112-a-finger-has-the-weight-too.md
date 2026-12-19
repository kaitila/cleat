# D0112: A finger moves the site's pages with the same weight as a wheel

Date: 2026-12-19. Status: active. No foreman task (asked for in a session by the owner). Changes how [D0092](D0092-calm-landing-and-brand-page.md) and [D0102](D0102-landing-page-gallery.md) scroll on a touch screen.

## Context
The owner: "On phone, the scrolling on the brand page on the landing page doesn't work that nicely. It's really snappy and sharp."

On a touch screen the browser scrolled. The landing page snapped to rooms in CSS (`mandatory`, with `scroll-snap-stop: always`), and so did the brand page on a large or sideways screen. iOS uses its fast braking for every flick on a page that snaps, and there is no property to soften it: in a phone-sized Chromium one flick moved the page up to 95 pixels in a frame. On an upright phone the brand page didn't snap or have any weight at all, and rested with parts of two slides showing.

## Decision
- **One motion, whatever moves the page.** `site/brand/scroll.js` takes the finger too, for both pages. The page follows it exactly. Let go of, it carries on at the finger's speed and the spring of `glide.js` eases it onto a whole page, without a jolt and never past it. The same flick now peaks at about 40 pixels a frame.
- **A flick is one page.** A second flick while the page still glides is one more. A touch stops the glide. Dragged and let go of slowly, it goes to the nearer page.
- **A page taller than the screen** (the first room and several slides, on a phone) is moved about in freely and stops at its end; a harder throw goes on to the next. From below one comes in at its end.
- **No CSS scroll snapping** in the site, even as a fallback: having it at all brings the hard braking back. A test holds this.
- **What stays the browser's**: two fingers, a sideways swipe, a long press (selecting text), pulling past either end (loading the page again), and everything under reduced motion. But for reduced motion, the page settles onto a whole one from wherever its scrolling leaves it.
- **On an upright phone a slide is at least the screen's height**, so at rest it is alone there.
- **Two hard edges went with it** on the landing page: the rings' picture fades out at its foot, and a room no longer cuts the words that arrive from outside it.

## Alternatives
- `scroll-snap-type: proximity`, or dropping only `scroll-snap-stop`: iOS brakes the same for any snapping.
- The browser's own scrolling with no snapping, and a glide to the nearest page once it ends: the flick first crawls to a stop between two pages, on the landing page's bare wall, and then moves again.

## Risk
- The phone's address bar stays open, as the browser doesn't see a scroll. The rooms and slides are sized for that (`svh`, and `dvh` for the works).
- In iOS's low power mode a page draws 30 frames a second, so the glide is coarser there than the browser's own scrolling would be.
- Checked with touch events in a phone-sized Chromium, not on an iPhone.

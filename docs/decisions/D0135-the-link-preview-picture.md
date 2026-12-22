# D0135: A link to the site previews with the mark

Date: 2026-12-22. Status: active.

## Why
A link to https://cleat.kaitila.dev in a chat or a mail showed only the title and the address beside an empty grey square: the page named no picture for a preview.

## Decision
- **The landing page names the app's mark as its preview picture** (`og:image`, with Open Graph's title, description, address and the picture's words, and `twitter:card` `summary`, the small square kind). It is the mark of `src/web/mark.svg` drawn white on a full black square, 512 × 512, at `site/img/preview.png`; the reader rounds its corners.
- **Its address is whole** (`https://cleat.kaitila.dev/img/preview.png`): the preview is fetched by another host, which can't follow a relative one. GitHub Pages' copy names the same address.
- Small, not the large card with a render: the owner asked for the small picture, and the mark is what reads at that size.

# D0068: Avatars on plugin rows, pictures through the runner, and grouped details

Date: 2026-12-03. Status: active. Extends D0057 (plugins) and D0062 (rows that open).

## Context
The owner asked for a people plugin's tab to be much cleaner, with people's profile pictures. A plugin could give only text: a row was a dot, a title, a detail and a meta, and an opened row was one long list of labelled fields. A people or company search reads better as faces and logos, and a long record reads better in groups. The pictures a CRM has are usually behind its own sign-in, which only the plugin holds; a page that loaded them from a plugin's link would need that sign-in in the page, or a public link, and would fetch from another host.

## Decision
- **A row and a person in details can have an `avatar`** `{ picture?, initials?, shape? }`: drawn in the dot's place, initials (the plugin's, else the title's first letters) in a round or square shape, with the picture faded in over them once it loads. A tone becomes a small dot on the avatar's corner. An opened row's avatar grows, so the row is the card's head.
- **A picture is a key, never a link.** The page asks `GET /api/plugins/:id/picture?key=`; the runner asks the plugin's `picture(key, ctx)`, which gives bytes. The runner accepts only PNG, JPEG, GIF or WebP, by their first bytes (never SVG, which can hold script), at most 512 KB, and serves them with `no-store`, `nosniff` and `default-src 'none'`. It keeps them in memory only (300 and 32 MB, for 30 minutes) and loads at most four of a plugin at once with sixteen waiting, so a search's rows don't flood the plugin's API. Another site can't load them: an `<img>` sends no Origin, so the route also refuses a cross-site `Sec-Fetch-Site` and sends `Cross-Origin-Resource-Policy: same-origin`.
- **A details field can have a `group`**: a quiet heading over it and the fields after it with the same group, a line between groups; the people's title is drawn as one more group. A person's `detail` may be 120 characters, so a line can say a relationship whole.

## Alternatives
- **Pictures as `data:` URLs inside the view**: no route, but every search would wait for every picture, views kept on disk would hold them, and the view's size would grow by the pictures.
- **Pictures as https links the page loads**: needs public links or a sign-in in the page, and fetches from hosts the runner doesn't know.
- **A details layout per plugin**: against D0057's rule that plugins give data and the dock draws it.

## Risk
- A plugin's `picture()` runs on each new key a page shows: a plugin whose API counts calls should give a `picture` key only for records that have one.

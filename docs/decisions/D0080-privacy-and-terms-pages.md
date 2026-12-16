# D0080: A privacy policy and terms beside the landing page

Date: 2026-12-16. Status: active. Builds on D0041 and D0052 (the landing page), D0078 (Cleat's own Google OAuth client).

## Context
Cleat's own Google OAuth client (D0078) needs a privacy policy and terms of service on the app's homepage domain before Google will verify it, and its consent screen links to both. The landing page is one screen that never scrolls (D0052), so the text can't go on it.

## Decision
- **Two pages beside it**: `site/privacy.html` and `site/terms.html`, served at `https://cleat.kaitila.dev/privacy.html` and `/terms.html`, linked from the landing page's footer and from each other.
- **They scroll.** Their stylesheet, `site/legal.css`, is their own: the landing page's `site.css` (one screen, `overflow: hidden`) is not loaded. It takes every value from `base.css`'s tokens, as `site.css` does, and the same lint checks it. Light only, no script.
- **They say what the code does.** No accounts, no telemetry, nothing sent to the authors; what stays on disk and where; what goes to Anthropic, OpenAI, Google, an IMAP provider, and the download hosts; for Google, the two scopes, what each plugin reads and keeps, and Google's Limited Use sentence word for word. `test/site.test.ts` checks the scopes against the plugins' own constants, so a new scope fails until the policy names it.
- **They may link out**: besides the repository, the privacy policy links Google's API Services User Data Policy and the Google account's connections page. Links only: the pages still load nothing from another host.
- **No governing law or legal entity** is named: there is none yet. The terms keep to the MIT licence's no-warranty and add the rest in plain words.

## Why not
- **On the landing page itself**: it would break the one screen (D0052).
- **Markdown in the repository** (`PRIVACY.md`): Google wants the policy on the homepage's domain, and a page on GitHub is not that.
- **`privacy/index.html` for a `/privacy/` address**: the pages' links would need `../`, unlike every other file of the site, for a nicer address nobody types.

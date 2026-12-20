# D0078: Calendar and Codes sign in to Google with Cleat's own OAuth client

Date: 2026-12-15. Status: superseded by D0114 (no client ships now). Where a grant and its client are kept superseded by D0081 (the runner's Google accounts; `CLEAT_CLIENT` is in `src/runner/google-accounts.ts`). Task T-0028. Supersedes D0059's "no shared OAuth client" (its "Why not"), and D0076's own client for Gmail; builds on D0077's Connect dialog.

## Context
Calendar (D0059) and Codes' Gmail inboxes (D0076) signed in with an OAuth client the person made themselves: a Google Cloud project, two APIs to enable, a consent screen, a Desktop client, its ID and secret pasted into Connect. That is ten minutes in a console most people have never opened, and D0077 had just made every other sign-in a click. The owner made a client for Cleat on 2026-12-15 in the Google Cloud project "Cleat": a Desktop app client, user type External, published (not testing, so its refresh tokens don't expire after 7 days), with the Calendar and Gmail APIs on and the scopes `calendar.readonly` and `gmail.readonly`.

## Decision
- **Cleat's client ships in the code** (`CLEAT_CLIENT` in `plugins/calendar/google.ts`), ID and secret both, in the public repo. Google's own rules treat an installed (Desktop) app's secret as not confidential: it is in every copy of the app. What keeps a sign-in the person's is PKCE (S256) and the loopback redirect on `127.0.0.1`, which stay as D0059 made them. The owner agreed to it being public.
- **Connect only picks an account.** Calendar's Connect asks one choice, "Sign in with Google" (offered) or "Use my own Google OAuth client (advanced)", then opens Google's consent page. Codes' first choice gains "Add a Gmail account with your own Google OAuth client (advanced)" beside "Add a Gmail account", which uses Cleat's client.
- **A person's own client still wins.** `clientId` and `clientSecret` in the plugin's options are used without asking, as before. The advanced choice asks for them, offering an own client signed in with before (Calendar's grant, or for Codes a Gmail inbox's, else Calendar's) and reusing its secret when the ID is the same. Calendar's Reconnect offers the advanced choice first when the saved grant was made with an own client.
- **A grant carries its client.** `google.json` and each Gmail inbox in `inboxes.json` keep the client ID and secret they were made with, Cleat's included, and refreshing uses those. Grants made with an own client before this change keep working untouched; nothing is migrated.
- **Tests** run the sign-in against a fake token endpoint and a fake Gmail; no test or script talks to Google.

## Risks
- **The unverified-app screen.** Until Google verifies the app, its consent page says "Google hasn't verified this app", and the person clicks **Advanced → Go to Cleat (unsafe)** to go on. The docs say so.
- **100 users.** An unverified app with sensitive or restricted scopes can be granted by at most 100 Google accounts over its life. Past that, new sign-ins are refused until the app is verified. The advanced own-client way is the way around it.
- **Gmail is a restricted scope.** `gmail.readonly` needs Google's verification plus a yearly third-party security assessment (CASA) before wide use; `calendar.readonly` is sensitive and needs verification without the assessment. Until then the shared client is for the owner and a few people; the own-client way stays documented for anyone else. If Google suspends the client, every grant made with it stops at its next refresh ("expired or was revoked: press Reconnect") and the person reconnects with their own client.
- **The owner's project holds the grants' client.** Revoking or rotating its secret breaks the grants made with it; the secret is kept in the grant so an own client's grants are never affected.

## Why not
- **Keep only the person's own client** (D0059): the console steps are the one sign-in in the app that still needs a manual, and most people would stop there.
- **A web-app client with a hosted redirect**: a server of Cleat's that every sign-in goes through, and a client secret that would really be a secret. Nothing in Cleat runs off the person's machine.
- **Asking nothing for Calendar (Cleat's client always, own only from options)**: the person couldn't reach their own client from Settings, which is the way past the 100-user cap and the unverified screen.

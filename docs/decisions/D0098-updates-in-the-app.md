# D0098: Updates in the app

Date: 2026-12-19. Status: active. Adds to D0083 (`cleat update`). Contract change: `/api/update`, `/api/update/check`, `/api/update/install`, and the `update` message.

## Context
The owner asked for people who have Cleat installed to be offered a new version when one is released: a check in Settings, and a prompt to update. Until now only `cleat update` in a terminal did it, from main's newest commit, and nothing had a version: `package.json` said 0.1.0 since the start.

## Decision
- **A version is a GitHub release** tagged `v<version>`. `.github/workflows/release.yml` publishes it when a push to main changes `package.json` to a version with no release yet. So releasing is one changed line in a pull request, and the tag is always at the code that calls itself that version.
- **The runner checks**, 10 seconds after it starts and every six hours, with one unauthenticated request to GitHub's `releases/latest`. Nothing about the person is sent; the privacy page says it happens.
- **The person decides.** The foot of the notch's list asks "Cleat 0.3.0 is out", Update or Later; Later is kept per version in the page's storage. Settings → About always has it: Check for updates, then Update to 0.3.0, with What's new to the release.
- **Update runs `cleat update --to <version>`** in a detached process: the same steps as the terminal's, at the release's commit. It has to outlive the runner, which its last step replaces. A clone pulls, as before.
- **Not while a task runs**: the install is refused with that line. One that starts during the download keeps the old runner (D0011), and the page says to press Update again.

## Why not
- **Offer every commit on main**: several a day land there; the prompt would never be gone.
- **Install by itself**: a restart cuts off work and changes the app under the person's hands.
- **Electron's autoUpdater**: it updates a signed, packaged app. Here the shell is a folder the runner's code builds, and the runner is most of the app.

## Limits
- Copies from before this version have no check: they need `cleat update`, or the install line, once.
- If the new runner doesn't start, nothing goes back to the old version by itself: `cleat up` says why, and `<dataDir>/update.log` has the update's output.

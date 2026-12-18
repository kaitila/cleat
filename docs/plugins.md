# Plugins

A plugin is a tab in the open dock, with a hotkey of its own if you want one: your calendar for today, a search of your CRM, anything you can turn into a list of rows. It is one TypeScript file. It gives back plain data, sections of rows, and the dock draws them; there is no HTML or CSS to write. Why it is built this way: [D0057](decisions/D0057-plugins.md).

## Where plugins live
- **Yours**: `plugins/<id>/plugin.ts` beside the config file, so `~/.config/cleat/plugins/<id>/plugin.ts` by default (`CLEAT_CONFIG` moves it with the file).
- **Built in**: the repo's `plugins/` folder. One of yours with a built-in's id takes its place.

The folder's name is the plugin's id: lowercase letters, digits and dashes, at most 40, starting with a letter or digit. A folder with another name, or without a `plugin.ts`, is skipped.

The runner loads every plugin when it starts. After you add or change one, press **Reload plugins** in Settings → Plugins (or `POST /api/plugins/reload`): the changed files are imported afresh, no restart needed.

A reload covers `plugin.ts` and the files it imports, directly or through one another, wherever they are: a `plugin.ts` that is only `export { default } from "/path/to/my-plugin/plugin.ts"` picks up changes there too. A file is run again when it, or something it imports, changed; the others keep running as they are, with what they hold in memory. Restart the runner (`cleat stop`, `cleat start`) after a change to:

A plugin whose import doesn't finish within 10 seconds (a top-level `await` that never resolves, say) shows "importing it never finished; restart the runner (cleat restart) to load it again" and the reload goes on without it: bun can't let go of a module that is still loading, so only a restart loads that plugin again.
- a package in `node_modules`;
- Cleat's own code (`src/`);
- a file imported by a name worked out as the plugin runs (`import(name)`).

## A first plugin
The quickest start is

```sh
cleat plugin new hacker-news
```

It writes `plugins/hacker-news/plugin.ts` beside the config file: a working plugin that searches Hacker News as you type (a plain `fetch`, no connector), with a `view()` that calls a connector's tool in comments. Its import is `import type` of this install's `src/plugin.ts`, so your editor knows the types and it keeps working if the install moves. If the runner is running, it is asked to reload and the tab is in the dock at once; otherwise the runner loads it when it starts. The name is the plugin's id (see above), and one that is taken is refused. Edit the file, then Reload plugins.

By hand, a plugin's file has one default export: an object with a `title` and a `view()`, a `search`, or both. A plain object works without any import:

```ts
// ~/.config/cleat/plugins/clocks/plugin.ts
export default {
  title: "Clocks",
  icon: "globe",
  hotkey: "CommandOrControl+Alt+T",
  async view(ctx) {
    const zones = (ctx.options.zones as string[] | undefined) ?? ["Europe/Helsinki", "America/New_York", "Asia/Tokyo"];
    const now = new Date();
    return {
      sections: [
        {
          title: "Now",
          rows: zones.map((zone) => ({
            title: zone.split("/").pop()!.replace(/_/g, " "),
            meta: now.toLocaleTimeString([], { timeZone: zone, hour: "2-digit", minute: "2-digit", hour12: false }),
          })),
        },
      ],
    };
  },
};
```

Save it, press Reload plugins, turn it on if it isn't, and press ⌘⌥T (Ctrl+Alt+T elsewhere): the dock opens on the Clocks tab.

With types, in the repo use `definePlugin` from `src/plugin.ts`, as the built-in ones do:

```ts
import { definePlugin } from "../../src/plugin";

export default definePlugin({ title: "Clocks", async view(ctx) { /* ... */ } });
```

A plugin of yours, outside the repo, takes the types alone, as `cleat plugin new` writes it: `import type { PluginDefinition } from "<cleat>/src/plugin";` and `export default { ... } satisfies PluginDefinition;`. Bun drops a type-only import when it runs the file, so only your editor reads the path. `<cleat>` is your clone, or the install's folder (`~/.bun/install/global/node_modules/cleat`).

## What a plugin defines
| Field | What it is |
|---|---|
| `title` | The tab's name, at most 40 characters. Required. |
| `about` | One line of what it gives, at most 80 characters ("Today's meetings, from your Google Calendar"). The first run offers the plugin with it, and Settings → Plugins shows it under its name. |
| `icon` | The tab's glyph: `calendar`, `search`, `people`, `mail`, `note`, `star`, `bolt`, `globe`, `chart`, `message`, `phone`, `link` or `list` (the default). |
| `hotkey` | An Electron accelerator (`"CommandOrControl+Alt+C"`) that opens the dock on the tab. The config's `hotkey` replaces it. |
| `tools` | The MCP tools `ctx.tool()` and `ctx.ask()` may call, by full name (`mcp__<server>__<tool>`), at most 50. Nothing else runs for the plugin. |
| `google` | The Google scopes the plugin uses through `ctx.google`, as full URLs (`"https://www.googleapis.com/auth/calendar.readonly"`), at most 20. `ctx.google.token()` gives tokens for these only, and while the plugin is on, linking a Google account asks for them too. See "Google accounts". |
| `enabled` | Whether it is on before Settings or the config says either way. Default: on for yours, off for the built-in ones. |
| `refreshMs` | How long a view is shown before opening the tab works it out again. Default 5 minutes, at least 1000. |
| `keep` | Whether the last view may be written to disk (`view.json`), so the tab shows it at once after a restart. Default `true`. `false` keeps it in memory only, for a view that holds what must not be stored, such as sign-in codes (D0076). |
| `view(ctx)` | The tab's content when it opens, and while the find field is empty. |
| `search` | `{ placeholder?, live?, run(query, ctx, how) }`: a find field at the tab's top. `run` gives a view for the query; `how.submitted` says whether the person pressed Enter (D0069). A plugin with a search and no view is asked `run("")` when its tab opens, so a hint (a `note`) shows there; answer it without calling a tool. |
| `details(key, ctx)` | What a row with `more` opens to, asked for each time one opens. See "Rows that open". |
| `picture(key, ctx)` | An avatar's picture: the image's bytes for a row's or a person's `avatar.picture`, or `null` for none. See "Avatars". |
| `login(ctx)` | A sign-in the plugin needs first, such as an OAuth grant for an API it calls directly. **Connect** beside the plugin in Settings runs it in the runner and shows its steps in a dialog ([D0077](decisions/D0077-in-app-sign-ins.md)); `cleat plugin login <id>` runs the same function in a terminal. It gives back one line saying what it did. Its `ctx` has `id`, `options`, `dataDir` and `signal` as a view's does (`signal` ends when the person cancels), plus `openUrl(url)` (the person's browser; http or https), `input(question, { secret?, initial?, choices? })` and `log`. `input` asks the person in the dialog (or the terminal): a line, a hidden line with `secret`, or one of `choices` (`{ value, label? }[]`, answered with its `value`; `initial` names the one offered). Keep what it gets in `ctx.dataDir`, where `view()` and `search()` find it. A plugin that uses Google keeps no grant of its own: its `ctx.google` also has `link({ scopes?, email? })`, which links an account (or adds scopes to one) in this same dialog, and it keeps which accounts the person picked (see "Google accounts"). |
| `signedIn(ctx)` | Whether `login()` has been done, so Settings says **Reconnect** rather than **Connect**. Quick and without the network: look for the file `login()` keeps in `ctx.dataDir`. `ctx` has `id`, `options`, `dataDir` and `googleAccounts` (the linked Google accounts, `{ email, scopes, ownClient, linkedAt }[]`). Left out, Settings always says Connect. |

A plugin needs a `view()`, a `search`, or both. One that doesn't load (a syntax error, no default export, a field of the wrong kind) is listed in Settings with the reason and never runs.

## Views, sections and rows
`view()` and `search.run()` give back a view:

```ts
{
  sections: [
    { title: "Today", rows: [ /* rows */ ], empty: "Nothing else today." },
  ],
  note: "A line under the sections.",
}
```

- A **section** has an optional `title`, its `rows`, and `empty`, the line shown when it has no rows.
- A **row** has a `title`, and optionally:
  - `detail`: a second, muted line;
  - `meta`: small text at the right end (a time, a count, a word);
  - `tone`: a dot before the title, `"accent"` (now, live), `"muted"` (past: the title is muted too) or `"error"`;
  - `avatar`: a picture in the dot's place, for a person or a company (see "Avatars"); the `tone` is then a small dot on its corner;
  - `badges` and `strength`: marks at the right end, before `meta` (see "Marks");
  - `url`: opens in your browser on a click. Only `http:` and `https:`; anything else is dropped;
  - `task`: a prompt. The row then has an **Ask** button that starts a session on it, in the workspace you used last, and grows the dock into the chat on it.
  - `copy`: text for the clipboard, such as a code (D0076). A row with no `url` or `more` is then a button: a click, or Enter once the arrow keys picked it, copies the text, and its `meta` says "Copied" for a moment. A row with a `url` gets a Copy button beside it, shown under the pointer as Ask is. Kept whole: longer than 2000 characters, it is dropped rather than cut;
  - `more`: the row opens to its details (below).
- `note`: an optional line under the sections.

Everything is text. The dock sets it as text, never as markup, so a plugin can't break the page or run script in it. What doesn't fit is cut: at most 20 sections, 200 rows a section, 500 characters a field (80 for a section's title, 60 for `meta`, 8000 for `task`), with "…" where it was cut. Anything that isn't a view is an error, shown in the tab.

### Avatars
A row about a person or a company reads best with their face or logo. Give it an `avatar` ([D0068](decisions/D0068-plugin-avatars.md)):

```ts
{ title: "Ada Example", detail: "Founder at Example Oy", avatar: { picture: "person:ada" } }
{ title: "Example Oy", avatar: { shape: "square", picture: "company:example" } }
```

- With no `picture`, or until it loads, or when it fails, the dock draws the `initials`: yours (one or two letters), else the first letters of the title's first and last words. `avatar: {}` is initials alone.
- `shape` is `"round"` (the default, for people) or `"square"` (companies, things).
- `picture` is a key of yours, not a link: the dock asks for it at `/api/plugins/<id>/picture`, and the runner asks your `picture(key, ctx)`, which gives back the image's bytes (a `Uint8Array` or an `ArrayBuffer`), or `null` for none. So a picture behind your own sign-in works, and the page fetches nothing from anywhere else. PNG, JPEG, GIF or WebP, at most 512 KB; a square of 96 to 160 pixels looks sharp. Anything else, or a throw, leaves the initials.
- Pictures load as the rows show, at most four of a plugin at once. The runner keeps one in memory for half an hour, so a search shown again doesn't ask again, and never writes it to disk; the page keeps no copy either.
- A person in details (`people`) can have an `avatar` too.

### Marks
Say a count or a strength with a glyph rather than words ([D0070](decisions/D0070-arrow-keys-and-marks.md)). A row, a details field and a person in details can have:

```ts
badges: [{ icon: "mail", text: "14", label: "14 emails" }, { icon: "link", label: "Connected" }],
strength: { level: 3, label: "Warm" },
```

- A badge is one of the tab icons with a short `text` (12 characters; left out, the glyph alone). At most four.
- A strength is four rising bars, `level` 0 to 4 of them lit in the accent.
- `label` is required: it is the tooltip and what a screen reader reads, so the line itself can stay short. A field with marks may have `text: ""`.

### Rows that open
Give a row a `more`, a key of your own such as a record's id (1 to 200 characters), and the plugin a `details(key, ctx)`. The row is then a button: a click opens it in place and asks for its details. Another click, or Esc, closes it, and only one is open at a time.

```ts
export default definePlugin({
  title: "CRM",
  search: {
    async run(query, ctx) {
      const people = await findPeople(query, ctx.signal);
      return { sections: [{ rows: people.map((p) => ({ title: p.name, detail: p.company, more: p.id })) }] };
    },
  },
  async details(key, ctx) {
    const p = await getPerson(key, ctx.signal);
    return {
      fields: [{ label: "Email", text: p.email, copy: true }],
      peopleTitle: "Who knows them",
      people: [{ name: "Bo Example", detail: "strong", tone: "accent" }],
      links: [{ label: "Profile", url: p.url }],
    };
  },
});
```

- **Details** are `fields`, `people` (with an optional `peopleTitle` over them), `text` and `links`, all optional. They have the limits an event's have (below), and 80 characters for `peopleTitle`. A field with `copy: true` has a Copy button, shown on its line under the pointer. The dock draws an opened row as a card (D0069): the row's name as its title, the links and Ask right under it, then each `group` of fields under a small caption. `peopleGroup` names the group the people go in, after its fields ("Relationship"); without it they come last.
- Give fields a `group` ("Contact", "Career") to put them under a quiet heading, one group after another, with a line between: a long record reads at a glance. Fields without one come first, as before.
- The row's own `url` and `task` move into its details, as **Open link** and **Ask**. A session keeps its prompt, so leave private details out of `task`.
- **They are never kept** ([D0062](decisions/D0062-row-details.md)), so they can hold what shouldn't be stored: Cleat doesn't write them to disk or log them, and the dock's page has them only while the row is open. Opening it again asks again. Your own code decides what it stores: don't log them or write them to `ctx.dataDir`.
- A key longer than 200 characters, or an empty one, makes the whole view an error. A newer `details()` of the same plugin aborts the one before (its `ctx.signal`).

### A timeline
A view can also have a `timeline`, drawn as a calendar draws a day: hours down the side, a bar per event as long as it lasts, overlapping ones side by side, all-day ones above, and a red mark at now. A click on an event expands it in place; another click, or Esc, closes it. `sections` is still required: `[]` when the timeline is all there is.

```ts
{
  timeline: {
    title: "Monday 30 November",
    start: "2026-11-30T00:00:00+02:00",
    end: "2026-12-01T00:00:00+02:00",
    timeZone: "Europe/Helsinki",
    events: [
      {
        id: "review",
        title: "Design review",
        start: "2026-11-30T11:00:00+02:00",
        end: "2026-11-30T12:00:00+02:00",
        detail: "Room 1 · 2 others",
        fields: [{ label: "Where", text: "Room 1" }],
        people: [{ name: "Ada Example", detail: "accepted", tone: "accent" }],
        text: "Agenda\n• The new dock",
        links: [{ label: "Join call", url: "https://meet.example/abc" }],
        task: "Prepare me for the design review.",
      },
    ],
    empty: "Nothing today.",
  },
  sections: [],
}
```

- **The timeline** has a `start` and an `end` (at most 48 hours apart), and optionally a `title`, the `timeZone` its hours are written in (yours when left out) and `empty`, the line shown with no events.
- **Times** are ISO 8601 with an offset or `Z` (`new Date().toISOString()` is one), so they mean the same wherever they are read. What is outside the timeline is cut off.
- **An event** has an `id` of its own, which keeps it open when the view is worked out again, a `title`, a `start` and an `end`, and optionally:
  - `meta`: its time in your own words, instead of "11:00–12:00";
  - `detail`: a muted line, on bars with room for it and on the opened event;
  - `allDay`: above the hours instead of among them;
  - `tone: "muted"`: only an outline, for one you don't attend. The dock itself tells what is over or on now;
  - what it expands to: `fields` (labelled lines, with a Copy button when a field has `copy: true`), `people` (a name, a word or two, and a dot in a `tone`), `text` (its line breaks are kept), `links` (buttons, `http:` and `https:` only) and `task` (an Ask button, as on a row).

At most 200 events are kept, each with 40 fields, 100 people, 10 links and 4000 characters of `text`. A time without an offset or an unknown time zone is an error, shown in the tab. The types are in `src/plugin.ts` (`PluginTimeline`, `PluginEvent`).

## The context
`view(ctx)` and `search.run(query, ctx, how)` get a `PluginContext` (and the search `how`, `{ submitted }`):

| | |
|---|---|
| `ctx.id` | The plugin's id. |
| `ctx.options` | The plugin's own options: the config's `plugins.<id>.options` (`{}` when none). |
| `ctx.dataDir` | A folder of its own, `<data folder>/plugins/<id>/`, for files it keeps. The runner keeps the last view there too, as `view.json`. |
| `ctx.signal` | Aborts when the work is no longer wanted: a newer search of the same plugin, or the runner stopping. Pass it to `fetch`. |
| `ctx.tool(name, args)` | Calls one MCP tool. See below. |
| `ctx.ask(prompt, schema, options?)` | Asks Claude for an answer of a JSON schema's shape. See below. |
| `ctx.log(...parts)` | A line in the runner's log, with the plugin's id. |
| `ctx.google` | The Google accounts linked in Settings → Accounts: `accounts()` and `token(email, scope)`. See "Google accounts". |

There is no `ctx.fetch`: plain `fetch` works, with `{ signal: ctx.signal }`.

## Your connectors: `ctx.tool`
`ctx.tool(name, args)` calls one MCP tool, such as one of your claude.ai connectors (Google Calendar, Gmail, a CRM), with exactly those arguments, and gives back its result: parsed JSON when the result is JSON, else its text. A tool that answers an error throws with the tool's own words.

It runs through Claude Code with your login and your connectors, in a one-off process allowed to run that one tool and nothing else: no built-in tools, none of your allow rules, no approvals (nobody is there to answer one). A small model makes the call, and the runner pins the arguments to yours whatever it wrote. It takes some seconds, about 7 to 10 on the owner's Mac, so a view built on it is kept for `refreshMs` and a search on it runs on Enter.

The tool must be in the plugin's `tools`; any other name throws before anything runs. If its connector isn't connected, or needs a sign-in, the call says so.

**A tool's full name** is `mcp__<server>__<tool>`, the server's name with every character but letters, digits, `_` and `-` turned into `_`. A claude.ai connector's server is `claude_ai_<its name>`: `mcp__claude_ai_Google_Calendar__list_events`, `mcp__claude_ai_Gmail__search_threads`. To find one, run `/mcp` in Claude Code and look at the server's tools. The chat shows a call in words ("Google Calendar list events"), which is the full name with `mcp__claude_ai_` dropped and `_` for the spaces; a session's `tool_use` events (`GET /api/sessions/:id/events`) carry the full name itself.

## When one call is not enough: `ctx.ask`
`ctx.ask(prompt, schema, { tools?, model? })` asks Claude, allowed only the plugin's `tools` (or the ones you list, which must be among them), for an answer of the JSON schema's shape. Use it for what one call can't do: several calls, sorting, summing up. It is slower than `ctx.tool`, tens of seconds on the default model (`sonnet`); pick another with `model`.

```ts
const answer = await ctx.ask<{ unread: { from: string; subject: string }[] }>(
  "List my unread email from today that needs an answer.",
  { type: "object", properties: { unread: { type: "array", items: { type: "object", properties: { from: { type: "string" }, subject: { type: "string" } }, required: ["from", "subject"] } } }, required: ["unread"] },
);
```

## Google accounts
A Google account is linked once, in Settings → Accounts → Google, and every plugin that declares `google` scopes uses it ([D0081](decisions/D0081-google-accounts-in-one-place.md)). The runner keeps the sign-in (the OAuth client it was made with and its refresh token, in `<data folder>/google-accounts.json`, readable by you only) and refreshes the access tokens; a plugin never sees a refresh token or a client secret.

- `await ctx.google.accounts()`: the linked accounts, each `{ email, scopes, ownClient, linkedAt }`.
- `await ctx.google.token(email, scope)`: an access token, good for some minutes, for one of the plugin's `google` scopes. It throws, saying what to do, when the account isn't linked (removed in Settings), hasn't given that scope, or its sign-in was revoked.
- In `login(ctx)`, `await ctx.google.link({ scopes, email })` links an account through the same dialog (Google's consent page asks for `scopes` and what the plugins that are on use, keeping what was given before), or with `email` adds the scopes to that account (incremental consent). Only on the person's say: ask first.

```ts
async view(ctx) {
  const picked = JSON.parse(await Bun.file(`${ctx.dataDir}/accounts.json`).text()).accounts as string[];
  const token = await ctx.google.token(picked[0]!, "https://www.googleapis.com/auth/calendar.readonly");
  const res = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary/events", { headers: { authorization: `Bearer ${token}` }, signal: ctx.signal });
  // ...
}
```

Keep which accounts the person picked in `ctx.dataDir`, by address, and leave out the ones `accounts()` no longer lists: removing an account in Settings revokes it at Google and forgets it, and the plugin then stops using it.

## A search
```ts
// ~/.config/cleat/plugins/wikipedia/plugin.ts: a live search of a public API, no agent at all.
export default {
  title: "Wikipedia",
  icon: "search",
  search: {
    placeholder: "Search Wikipedia",
    live: true,
    async run(query, ctx) {
      const url = `https://en.wikipedia.org/w/api.php?action=opensearch&format=json&limit=10&search=${encodeURIComponent(query)}`;
      const [, titles, , links] = (await (await fetch(url, { signal: ctx.signal })).json()) as [string, string[], string[], string[]];
      return {
        sections: [{ rows: titles.map((title, i) => ({ title, url: links[i], task: `Summarise the Wikipedia article "${title}" for me.` })), empty: "Nothing found." }],
      };
    },
  },
};
```

`live: true` searches as you type, 200 ms after the last key: only for a cheap search like this one. Without it a search runs when you press Enter, which is right for one that calls `ctx.tool`. A live search runs again on Enter with `how.submitted` true: a plugin that is cheap by name but slow by description (an agent) can keep the slow way for then and answer a live search with a `note` saying so (D0069). A newer search aborts the one before (its `ctx.signal`); the last answer stays on screen until the next one comes. Esc empties the find field, and the dock forgets every search once it has been away 10 seconds, so a hotkey opens a fresh field. The built-in Calendar plugin (`plugins/calendar/plugin.ts`) is a view that calls an API directly, with a token from a linked Google account (D0059, D0081).

## Turning plugins on, hotkeys, options
In Settings → Plugins each plugin is one row: its name, a line (built in or yours; for one that is on, what it still needs: a Google account, or its own sign-in under Accounts), its hotkey if it has one, and its switch. A plugin's sign-in is never in its row: Settings → Accounts holds every sign-in (D0082), each plugin with a login of its own as one row with Connect. Click the name to open the row: it lists the tools the plugin uses and has its hotkey (record it, or Clear for none). From six plugins on, a filter over the list finds one by its name, its id or a tool it uses (D0063). Settings refuses a plugin's hotkey that is one of Cleat's own three or another plugin's; set by hand in the file, Cleat's own win, then the first plugin (built-in ones first, then by id) that asks for the key. Both are saved into the config file, beside the plugin's `options`, which only the file sets:

```json
{
  "plugins": {
    "calendar": { "enabled": true },
    "clocks": { "hotkey": "CommandOrControl+Alt+K", "options": { "zones": ["Europe/Helsinki", "Asia/Tokyo"] } },
    "crm": { "enabled": false, "hotkey": null }
  }
}
```

`hotkey: null` means none; left out, the plugin's own. The ids are checked when the config is read: a bad one stops the runner from starting, with the reason.

### What each side of the notch opens
Settings → Plugins, **When the pointer enters the notch**: pick what opens when you come in from the left, from the right and from below, Sessions or any plugin that is on (D0060). It is drawn as the top of your screen with the notch in it and a tile on each side; click a tile to choose, and the way in it stands for lights up (D0063). It works the same on the pill, without a notch. Each is Sessions until you change it, and a change applies at once. In the config file:

```json
{ "notchSides": { "left": "calendar", "right": "crm", "below": "sessions" } }
```

A session that is peeking with news still opens first. A side whose plugin is off or gone opens Sessions, and Settings marks it "(off)". On Linux the dock doesn't see the pointer before it is on the notch, so it goes by the nearest edge.

## The built-in plugins
There are two, and they are off until turned on. A plugin only you can use is never built in: keep it beside your config file, out of the repo ([D0061](decisions/D0061-built-in-plugins-for-anyone.md)).

| Plugin | What it shows | Hotkey |
|---|---|---|
| `calendar` | Today as a timeline (D0060), read from the Google Calendar API directly (no Claude, a fraction of a second; D0059). An event expands to its participants and their answers, its place, room and organizer, its description, Join call and Open in Calendar; Ask prepares you for the meeting. The one on now is in the accent, past ones are muted, and declined ones are only an outline. An event over midnight is cut to today, with its real times in words. Refreshed every 2 minutes. Needs a linked Google account and **Connect** once to pick it (below). | CommandOrControl+Alt+C |
| `codes` | The sign-in codes and links of the last 15 minutes from every inbox you connect, newest first ([D0076](decisions/D0076-sign-in-codes.md)): Gmail accounts through the Gmail API, other inboxes over IMAP. A click (or Enter, picked with the arrow keys) copies a code; a link opens in your browser, and its Copy button copies it. A code under 2 minutes old is in the accent, one over 10 is muted. Plain rules find the codes: no model reads your mail. Kept in memory only, never on disk. Refreshed every 15 s while you look at it. Needs **Connect** once per inbox (below). | CommandOrControl+Alt+O |

### Google accounts: linking once
Calendar and Codes' Gmail read Google's APIs with the Google accounts linked in **Settings → Accounts → Google** ([D0081](decisions/D0081-google-accounts-in-one-place.md)); the first run's Accounts step links one too. **Link a Google account** opens the sign-in dialog and asks how to sign in: **Sign in with Google** (Cleat's own OAuth client, [D0078](decisions/D0078-shared-google-client.md)) or **Use my own Google OAuth client (advanced)**. Google's consent page opens in your browser, where you pick your account; its answer comes back on `127.0.0.1`. One consent covers both plugins: it asks for what the plugins that are on use (`calendar.readonly`, `gmail.readonly`; both when none is on yet) and your address (`openid email`), keeping what the account gave before. The sign-in is kept in `<data folder>/google-accounts.json`, readable by you only.

Each account shows what it gives (Calendar, Gmail) and **Remove**, which asks once more on the button, then revokes Cleat's access at Google (when Google can be reached) and forgets the account and its tokens. Calendar and Codes stop using it at once.

Until Google has verified Cleat's client, the consent page says **Google hasn't verified this app**: press **Advanced**, then **Go to Cleat**.

#### Using your own OAuth client
The advanced way, for a Workspace that blocks unverified apps, or once Cleat's client has reached Google's limit of 100 people. Make a client once, in a couple of minutes:

1. In [Google Cloud Console](https://console.cloud.google.com/), pick or create a project, and under **APIs & Services → Library** enable the **Google Calendar API** and the **Gmail API** (one client does both).
2. Under **APIs & Services → OAuth consent screen**, set it up: **Internal** if your Google account is a Workspace one (only your organization can use it, no review), otherwise **External** with yourself added as a test user. The scopes it asks are `calendar.readonly`, `gmail.readonly`, `openid` and `email`.
3. Under **APIs & Services → Credentials**, **Create credentials → OAuth client ID**, application type **Desktop app**. Keep its client ID and client secret.
4. Press **Link a Google account** and pick **Use my own Google OAuth client (advanced)**. It asks for the client ID and secret, and offers an own client linked with before. Or put `clientId` and `clientSecret` in the config's `plugins.calendar.options` (or `plugins.codes.options`): then a link from that plugin's Connect uses them without asking.

An account keeps the client it was linked with, so adding a scope to it later uses that client again.

**From before:** a sign-in Calendar kept (`plugins/calendar/google.json`) and the Gmail inboxes Codes kept (in `plugins/codes/inboxes.json`) are moved into the linked accounts when the runner starts, each with the client it was made with, merged by address: Calendar then shows that account and Codes keeps its inboxes, without connecting again. Calendar's old file has no address, so the runner asks Google for its primary calendar's id once; offline, it tries again a minute later, and the old file stays until then.

### Calendar: which accounts
Calendar shows every linked account that has given it Calendar access, together: link an account in Settings → Accounts and turn Calendar on, nothing more (D0082). To leave one out, open Calendar's row in Settings → Plugins and press **Choose…** (or run `cleat plugin login calendar`): **Hide** an account, **Show** a hidden one again, give an account Calendar access (asked only when you say yes, with Google's consent page again for that account), or **Link another Google account** right there. Calendar keeps only the addresses you hid, in `<data folder>/plugins/calendar/accounts.json`.

With no linked account that has Calendar access, the tab says to link one in Settings → Accounts. A sign-in that was revoked or expired says to link it again in Settings → Accounts. By default it shows each account's primary calendar; `"options": { "calendars": ["primary", "team@group.calendar.google.com"] }` shows several (the ids are in Google Calendar's settings for each calendar), from each account that can read them; one that can't is a line under the timeline.

### Codes: which inboxes
Codes reads the Gmail of every linked account that has given it Gmail access, with nothing to add (D0082). Open Codes' row in Settings → Plugins and press **Choose…** (or run `cleat plugin login codes`) to add an inbox over IMAP, add a Gmail account that isn't read yet, or **Stop reading** one. The IMAP inboxes, and the Gmail ones you stopped, are kept in `<data folder>/plugins/codes/inboxes.json`, readable by you only, and the tab shows every inbox together.

- **Gmail**: **Add a Gmail account** picks a linked Google account Codes doesn't read yet (or links another right there), and asks Google for Gmail access first, on your yes, when the account hasn't given it. Only the address is kept here, and only for one you stopped; the sign-in is the runner's. Google lists `gmail.readonly` as a restricted scope: until Cleat's client has passed Google's review, its consent page shows the unverified-app screen, and with your own client a personal Gmail with an **External** app in testing mode has to sign in again every 7 days (kept **Internal** in a Workspace it needs no review). An account removed in Settings → Accounts is no longer read.
- **IMAP** is for any other inbox that takes an app password: iCloud, Fastmail, Yahoo, your own server. Make an app password in the account's security settings. The command guesses the server from the address (`imap.mail.me.com` for iCloud; TLS on port 993, or `host:port`), tries to sign in, and saves the inbox only if that worked. Outlook.com and Microsoft 365 no longer take app passwords over IMAP, so they can't be added this way yet.

It only reads: IMAP looks at INBOX without marking anything read, and Gmail reads the inbox, never spam or trash. An inbox it can't read gets a line under "Couldn't read" with the reason. `"options": { "minutes": 30 }` looks further back (1 to 1440 minutes).

## In the dock
The tabs show when at least one plugin is on: Sessions first, then one per plugin, an icon each (the name and hotkey as the tooltip). On a Mac's notch they sit in the notch's band, on its left wing; without one, as a row at the panel's top. A plugin's tab has its title, the find field when it has a search, Refresh when it has a view, the rows, and a status line. In the find field, Down and Up pick a row that opens, links or copies (the keyboard stays in the field, so typing goes on), Enter opens or copies the picked one, and Esc lets it go (D0070). The status line says when the view was worked out, "updating…" while a new one loads, or the last error.

Every opening of the dock, by the pointer or a click, starts on Sessions; a click on a tab or a plugin's hotkey shows a plugin's. A plugin's hotkey opens the dock on its tab with the keyboard in its find field. Pressed again on that tab, it closes the dock; from the chat it steps down to the tab. Opened by the key, the dock stays until the pointer has been on it and left, or Esc. Text in the find field holds the dock open, as a reply being typed does.

## How it runs
- **Views** are kept, in memory and in `view.json`, so a tab shows its last view at once, after a restart too. A plugin with `keep: false` is kept in memory only, and a `view.json` left from before is removed (D0076). Opening the tab works out a new one in the background when the kept one is older than `refreshMs` (or the last try failed, or you press Refresh), and the tab updates when it is done. While the dock is open on the tab, the page asks again every 10 s, so a view with a short `refreshMs` stays fresh as you look at it.
- **Timeouts**: a `view()` or a search that takes longer than 90 s is given up, with an error.
- **Errors**: whatever a plugin throws, or gives back that isn't a view, is shown in its tab ("Failed: …", or "the last update failed" over the last good view) and logged. It never stops the runner or another plugin.
- **Tests and CI** (`CLEAT_FAKE_AGENT=1`): `ctx.tool` answers `{ fake: true, tool, args }` and `ctx.ask` `{ fake: true, prompt }`, so nothing reaches Claude Code.

## Trust
A plugin is code, and it runs in the runner's process with your rights: it can read and write your files and reach the network as you can. Only install a plugin you would run yourself. Its `tools` are what it may call on your connectors, without asking you each time, once you turn it on; read them (Settings lists them) before you do, and be wary of a plugin that lists tools that write or send.

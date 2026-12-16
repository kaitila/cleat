// The built-in Calendar plugin (D0059): the Google Calendar API called directly, through a stubbed
// fetch, with tokens from the runner's Google accounts (ctx.google, D0081); picking accounts in its
// Connect; no Claude Code anywhere.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDays, calendarLogin, calendarsOf, calendarView, dateIn, midnightIn, NOT_SIGNED_IN, overlaps, plainText, readHidden, SELECTION_FILE, shown, whenOf, writeHidden } from "../../plugins/calendar/plugin";
import calendar from "../../plugins/calendar/plugin";
import { EVENTS_URL, SCOPE } from "../../plugins/calendar/google";
import type { PluginGoogle } from "../../src/plugin";
import { CLEAT_CLIENT, GMAIL_SCOPE, GoogleAccounts, readAccounts, TOKEN_URL, withGrant, writeAccounts } from "../../src/runner/google-accounts";
import { cleanView, definitionOf } from "../../src/runner/plugins";
import { account, fakeGoogle, loginContext, staticGoogle } from "./google-fake";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function folder(): string {
  const d = mkdtempSync(join(tmpdir(), "cleat-calendar-"));
  dirs.push(d);
  return d;
}

const ME = "me@example.com";

interface Call {
  url: URL;
  init?: RequestInit;
}

/** A fake Calendar API: events.list, each calendar's answer from `byCalendar`. Tokens are ctx.google's. */
function google(byCalendar: Record<string, { items?: unknown[]; timeZone?: string }>) {
  const calls: Call[] = [];
  const fetcher = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const m = url.pathname.match(/\/calendar\/v3\/calendars\/([^/]+)\/events$/);
    if (m) {
      if (new Headers(init?.headers).get("authorization") !== "Bearer access-1") return Response.json({ error: { message: "no auth" } }, { status: 401 });
      return Response.json(byCalendar[decodeURIComponent(m[1]!)] ?? { items: [] });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetcher, calls, events: () => calls.filter((c) => c.url.href.startsWith(EVENTS_URL)) };
}

/** Calendar's folder hiding nothing: every linked account with Calendar access is shown (D0082). */
const signedIn = folder;

/** A folder that hides `emails`. */
function hiding(emails: string[]): string {
  const d = folder();
  writeHidden(d, emails);
  return d;
}

const ctx = (dataDir: string, options: Record<string, unknown> = {}, google: PluginGoogle = staticGoogle([account(ME)])) => ({ options, dataDir, signal: new AbortController().signal, google });

describe("Calendar's view", () => {
  test("not signed in: no call, and the tab says how to sign in", async () => {
    const g = google({});
    const none = staticGoogle([]);
    const v = await calendarView(ctx(folder(), {}, none), g.fetcher);
    expect(v).toEqual({ sections: [], note: NOT_SIGNED_IN });
    expect(NOT_SIGNED_IN).toBe("No Google account with Calendar access yet: link one in Settings → Accounts.");
    const signed = (dataDir: string, googleAccounts: ReturnType<typeof account>[]) => calendar.signedIn!({ id: "calendar", options: {}, dataDir, googleAccounts });
    // No account linked, or removed in Settings → Accounts, or one without Calendar access: not signed in, and not read.
    expect(signed(folder(), [])).toBe(false);
    expect(signed(folder(), [account(ME, [GMAIL_SCOPE])])).toBe(false);
    expect(await calendarView(ctx(folder(), {}, staticGoogle([account(ME, [GMAIL_SCOPE])])), g.fetcher)).toEqual({ sections: [], note: NOT_SIGNED_IN });
    // Hidden: not signed in either, and not read.
    const hidden = staticGoogle([account(ME)]);
    expect(signed(hiding([ME]), [account(ME)])).toBe(false);
    expect(await calendarView(ctx(hiding([ME]), {}, hidden), g.fetcher)).toEqual({ sections: [], note: NOT_SIGNED_IN });
    expect([...none.asked, ...hidden.asked]).toEqual([]);
    expect(g.calls).toHaveLength(0);
  });

  test("a linked account with Calendar access is shown without any Connect (D0082); hidden ones are left out", async () => {
    const g = google({ primary: { items: [] } });
    const linked = [account(ME), account("work@example.com"), account("mail@example.com", [GMAIL_SCOPE])];
    const dir = folder();
    // No accounts.json at all.
    expect(calendar.signedIn!({ id: "calendar", options: {}, dataDir: dir, googleAccounts: linked })).toBe(true);
    expect(shown(readHidden(dir), linked)).toEqual([ME, "work@example.com"]);
    const all = staticGoogle(linked);
    await calendarView(ctx(dir, {}, all), g.fetcher, new Date("2026-11-30T10:00:00Z"));
    expect(all.asked).toEqual([[ME, SCOPE], ["work@example.com", SCOPE]]);
    // One hidden: only the other is read.
    const some = staticGoogle(linked);
    await calendarView(ctx(hiding(["work@example.com"]), {}, some), g.fetcher, new Date("2026-11-30T10:00:00Z"));
    expect(some.asked).toEqual([[ME, SCOPE]]);
    // The file keeps addresses, lower case, once each; anything else in it is nothing hidden.
    const odd = folder();
    writeHidden(odd, ["a@example.com", "a@example.com"]);
    expect(JSON.parse(readFileSync(join(odd, SELECTION_FILE), "utf8"))).toEqual({ hidden: ["a@example.com"] });
    writeFileSync(join(odd, SELECTION_FILE), JSON.stringify({ hidden: ["A@Example.com", "a@example.com", "no-at", 7] }));
    expect(readHidden(odd)).toEqual(["a@example.com"]);
    // The old file (the accounts picked, D0081) hides nothing.
    writeFileSync(join(odd, SELECTION_FILE), JSON.stringify({ accounts: [ME] }));
    expect(readHidden(odd)).toEqual([]);
    writeFileSync(join(odd, SELECTION_FILE), "not json");
    expect(readHidden(odd)).toEqual([]);
  });

  // A fixed day in Helsinki (UTC+2), so nothing here depends on this machine's zone or the time it runs.
  const ZONE = "Europe/Helsinki";
  const NOW = new Date("2026-11-30T10:00:00Z");
  const timeline = async (items: unknown[], now = NOW, timeZone = ZONE) => {
    const v = await calendarView(ctx(signedIn()), google({ primary: { items, timeZone } }).fetcher, now);
    expect(v.sections).toEqual([]);
    // What it gives is what the runner takes.
    expect("error" in cleanView(v)).toBe(false);
    return v.timeline!;
  };

  test("only today, as a timeline, in order: nothing of tomorrow, no cancelled ones or working locations", async () => {
    const t = await timeline([
      { id: "b", summary: "Late", start: { dateTime: "2026-11-30T20:00:00+02:00" }, end: { dateTime: "2026-11-30T22:00:00+02:00" } },
      { id: "a", summary: "Standup", start: { dateTime: "2026-11-30T09:30:00+02:00" }, end: { dateTime: "2026-11-30T10:00:00+02:00" } },
      { id: "c", summary: "Cancelled thing", status: "cancelled", start: { dateTime: "2026-11-30T11:00:00+02:00" }, end: { dateTime: "2026-11-30T12:00:00+02:00" } },
      { id: "d", summary: "Home", eventType: "workingLocation", start: { date: "2026-11-30" }, end: { date: "2026-12-01" } },
      { id: "e", summary: "Tomorrow", start: { dateTime: "2026-12-01T09:00:00+02:00" }, end: { dateTime: "2026-12-01T10:00:00+02:00" } },
      { id: "f", summary: "All of tomorrow", start: { date: "2026-12-01" }, end: { date: "2026-12-02" } },
    ]);
    expect(t).toMatchObject({ title: "Monday 30 November", start: "2026-11-29T22:00:00.000Z", end: "2026-11-30T22:00:00.000Z", timeZone: ZONE });
    expect(t.events.map((e) => [e.id, e.title, e.meta])).toEqual([
      ["primary/a", "Standup", "09:30–10:00"],
      ["primary/b", "Late", "20:00–22:00"],
    ]);
  });

  test("an event expands to its participants and their answers, place, room, plain-text description and links", async () => {
    const [e] = (
      await timeline([
        {
          id: "m",
          summary: "Planning",
          location: "Founders House",
          hangoutLink: "https://meet.google.com/abc",
          htmlLink: "https://www.google.com/calendar/event?eid=1",
          description: "<b>Agenda</b><br><ul><li>One &amp; two</li></ul><a href=\"https://example.com/doc\">the doc</a><script>x</script>",
          start: { dateTime: "2026-11-30T13:00:00+02:00" },
          end: { dateTime: "2026-11-30T14:00:00+02:00" },
          attendees: [
            { email: "no@example.com", responseStatus: "declined" },
            { email: "wait@example.com", responseStatus: "needsAction", optional: true },
            { email: "me@example.com", self: true, responseStatus: "accepted" },
            { email: "ada@example.com", displayName: "Ada", organizer: true, responseStatus: "accepted" },
            { email: "room@resource.calendar.google.com", displayName: "Room 1", resource: true, responseStatus: "accepted" },
          ],
        },
      ])
    ).events;
    expect(e!.people).toEqual([
      { name: "Ada", detail: "organizer, accepted", tone: "accent" },
      { name: "me@example.com (you)", detail: "accepted", tone: "accent" },
      { name: "wait@example.com", detail: "optional, no answer yet", tone: "muted" },
      { name: "no@example.com", detail: "declined", tone: "error" },
    ]);
    expect(e!.fields).toEqual([
      { label: "Where", text: "Founders House" },
      { label: "Room", text: "Room 1" },
    ]);
    expect(e!.text).toBe("Agenda\n\n• One & two\nthe doc (https://example.com/doc)x");
    expect(e!.links).toEqual([
      { label: "Join call", url: "https://meet.google.com/abc" },
      { label: "Open in Calendar", url: "https://www.google.com/calendar/event?eid=1" },
    ]);
    expect(e!.detail).toBe("Founders House · Video call · 3 others");
    expect(e!.tone).toBeUndefined();
    expect(e!.task).toContain('Prepare me for "Planning" (2026-11-30, 13:00–14:00)');
  });

  test("a call's link is found in the conference or the place; one the person declined is muted; no title says so", async () => {
    const when = { start: { dateTime: "2026-11-30T13:00:00+02:00" }, end: { dateTime: "2026-11-30T14:00:00+02:00" } };
    const [zoom, teams] = (
      await timeline([
        { id: "1", ...when, location: "https://zoom.example/j/1", organizer: { email: "boss@example.com" }, attendees: [{ self: true, email: "me@example.com", responseStatus: "declined" }] },
        { id: "2", ...when, conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:1" }, { entryPointType: "video", uri: "https://teams.example/2" }] } },
      ])
    ).events;
    expect(zoom).toMatchObject({ title: "(no title)", tone: "muted", links: [{ label: "Join call", url: "https://zoom.example/j/1" }], fields: [{ label: "Organizer", text: "boss@example.com" }] });
    expect(teams!.links).toEqual([{ label: "Join call", url: "https://teams.example/2" }]);
  });

  test("an event over midnight is clipped to today and says its real times; a day in the middle of one is all day", async () => {
    const t = await timeline([
      { id: "conf", summary: "Conference", start: { date: "2026-11-29" }, end: { date: "2026-12-02" } },
      { id: "gone", summary: "Yesterday's offsite", start: { date: "2026-11-29" }, end: { date: "2026-11-30" } },
      { id: "trip", summary: "Trip", start: { dateTime: "2026-11-28T10:00:00+02:00" }, end: { dateTime: "2026-12-02T10:00:00+02:00" } },
      { id: "night", summary: "Night shift", start: { dateTime: "2026-11-29T22:00:00+02:00" }, end: { dateTime: "2026-11-30T02:00:00+02:00" } },
      { id: "before", summary: "Last night", start: { dateTime: "2026-11-29T20:00:00+02:00" }, end: { dateTime: "2026-11-29T23:00:00+02:00" } },
      { id: "late", summary: "Into tomorrow", start: { dateTime: "2026-11-30T23:00:00+02:00" }, end: { dateTime: "2026-12-01T01:00:00+02:00" } },
    ]);
    const by = Object.fromEntries(t.events.map((e) => [e.title, e]));
    expect(Object.keys(by).sort()).toEqual(["Conference", "Into tomorrow", "Night shift", "Trip"]);
    expect(by.Conference).toMatchObject({ allDay: true, meta: "All day", start: t.start, end: t.end });
    expect(by.Trip).toMatchObject({ allDay: true, meta: "28 Nov 10:00–2 Dec 10:00" });
    expect(by["Night shift"]).toMatchObject({ start: t.start, end: "2026-11-30T00:00:00.000Z", meta: "29 Nov 22:00–02:00" });
    expect(by["Night shift"]!.allDay).toBeUndefined();
    expect(by["Into tomorrow"]).toMatchObject({ start: "2026-11-30T21:00:00.000Z", end: t.end, meta: "23:00–1 Dec 01:00" });
  });

  test("today is the calendar's, not the runner's", async () => {
    const lunch = { id: "l", summary: "Lunch", start: { dateTime: "2026-12-01T12:00:00+14:00" }, end: { dateTime: "2026-12-01T13:00:00+14:00" } };
    // 12:00 UTC on the 30th is already the 1st on Kiritimati (UTC+14), and still the 30th in Helsinki.
    const at = new Date("2026-11-30T12:00:00Z");
    expect((await timeline([lunch], at, "Pacific/Kiritimati")).title).toBe("Tuesday 1 December");
    expect((await timeline([lunch], at, "Pacific/Kiritimati")).events.map((e) => e.meta)).toEqual(["12:00–13:00"]);
    expect((await timeline([], at)).title).toBe("Monday 30 November");
  });

  test("several calendars from options.calendars, in start order, the same meeting in two of them kept apart", async () => {
    const event = (summary: string, hour: string) => ({ id: "same", summary, start: { dateTime: `2026-11-30T${hour}:00:00+02:00` }, end: { dateTime: `2026-11-30T${hour}:30:00+02:00` } });
    const g = google({ primary: { items: [event("Late", "22")], timeZone: ZONE }, "team@group.calendar.google.com": { items: [event("Early", "01")] } });
    const v = await calendarView(ctx(signedIn(), { calendars: ["primary", "team@group.calendar.google.com"] }), g.fetcher, NOW);
    expect(v.timeline!.events.map((e) => [e.id, e.title])).toEqual([
      ["team@group.calendar.google.com/same", "Early"],
      ["primary/same", "Late"],
    ]);
    expect(g.events()).toHaveLength(2);
    expect(calendarsOf({})).toEqual(["primary"]);
    expect(calendarsOf({ calendars: [] })).toEqual(["primary"]);
    expect(calendarsOf({ calendars: ["a", 3, ""] })).toEqual(["a"]);
  });

  test("an empty day says so", async () => {
    expect(await timeline([])).toMatchObject({ events: [], empty: "Nothing today." });
  });

  test("a description's HTML becomes text; what only looks like it stays", () => {
    expect(plainText("a < b and c > d")).toBe("a < b and c > d");
    expect(plainText("one<br>two<br/>three</p>four")).toBe("one\ntwo\nthree\nfour");
    expect(plainText('<a href="https://x.example/">https://x.example/</a> <a href="javascript:alert(1)">click</a>')).toBe("https://x.example/ click");
    expect(plainText("&lt;b&gt; &amp;lt; &#39;&#x41;&nbsp;&unknown; &#0;")).toBe("<b> &lt; 'A &unknown; &#0;");
  });

  test("asks the runner for a token and Google once for the events, recurring ones expanded, around today", async () => {
    const now = new Date();
    const g = google({ primary: { items: [] } });
    const accounts = staticGoogle([account(ME)]);
    await calendarView(ctx(signedIn(), {}, accounts), g.fetcher, now);
    // A token for the account picked and Calendar's scope; one events.list on the primary calendar, from yesterday to three days on.
    expect(accounts.asked).toEqual([[ME, SCOPE]]);
    expect(g.calls.map((c) => c.url.origin + c.url.pathname)).toEqual([`${EVENTS_URL}/primary/events`]);
    const q = g.events()[0]!.url.searchParams;
    expect(q.get("singleEvents")).toBe("true");
    expect(q.get("orderBy")).toBe("startTime");
    expect(q.get("timeMin")).toBe(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toISOString());
    expect(q.get("timeMax")).toBe(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3).toISOString());
    expect(new Headers(g.events()[0]!.init?.headers).get("authorization")).toBe("Bearer access-1");
  });

  test("several accounts: each one's calendar, ids kept apart; one that fails is a note, all failing an error", async () => {
    const g = google({ primary: { items: [{ id: "x", summary: "Standup", start: { dateTime: "2026-11-30T08:00:00Z" }, end: { dateTime: "2026-11-30T08:15:00Z" } }], timeZone: "Europe/Helsinki" } });
    const two = staticGoogle([account(ME), account("work@example.com")]);
    const v = await calendarView(ctx(signedIn(), {}, two), g.fetcher, new Date("2026-11-30T10:00:00Z"));
    expect(two.asked.map(([e]) => e).sort()).toEqual([ME, "work@example.com"]);
    expect(v.timeline!.events.map((e) => e.id)).toEqual([`${ME}/primary/x`, "work@example.com/primary/x"]);
    const one = staticGoogle([account(ME), account("work@example.com")], { "work@example.com": "work@example.com hasn't given Cleat Calendar access" });
    const partly = await calendarView(ctx(signedIn(), {}, one), g.fetcher, new Date("2026-11-30T10:00:00Z"));
    expect(partly.timeline!.events).toHaveLength(1);
    expect(partly.note).toBe("Couldn't read work@example.com: work@example.com hasn't given Cleat Calendar access");
    const none = staticGoogle([account(ME)], { [ME]: "the Google sign-in of me@example.com has expired or was revoked: link it again in Settings → Accounts" });
    expect(calendarView(ctx(signedIn(), {}, none), g.fetcher)).rejects.toThrow("link it again in Settings → Accounts");
  });


  test("an API error says what Google said", async () => {
    const failing = async () => Response.json({ error: { message: "Calendar usage limits exceeded." } }, { status: 403 });
    expect(calendarView(ctx(signedIn()), failing)).rejects.toThrow("Google Calendar answered 403: Calendar usage limits exceeded.");
  });

  test("days and times are the calendar's time zone's, not the runner's", () => {
    expect(midnightIn("2026-11-27", "Europe/Helsinki").toISOString()).toBe("2026-11-26T22:00:00.000Z");
    expect(midnightIn("2026-07-01", "Europe/Helsinki").toISOString()).toBe("2026-06-30T21:00:00.000Z");
    expect(midnightIn("2026-11-27", "America/Los_Angeles").toISOString()).toBe("2026-11-27T08:00:00.000Z");
    expect(midnightIn("2026-03-08", "America/Los_Angeles").toISOString()).toBe("2026-03-08T08:00:00.000Z");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    const late = new Date("2026-11-26T23:30:00Z");
    expect(dateIn(late, "Europe/Helsinki")).toBe("2026-11-27");
    expect(dateIn(late, "America/Los_Angeles")).toBe("2026-11-26");
    const meeting = { summary: "Sync", start: { dateTime: "2026-11-26T23:30:00Z" }, end: { dateTime: "2026-11-27T00:30:00Z" } };
    expect(overlaps(meeting, "2026-11-27", "Europe/Helsinki")).toBe(true);
    expect(overlaps(meeting, "2026-11-26", "Europe/Helsinki")).toBe(false);
    expect(overlaps(meeting, "2026-11-26", "America/Los_Angeles")).toBe(true);
    expect(whenOf(meeting, "2026-11-27", "Europe/Helsinki")).toBe("01:30–02:30");
  });

  test("the definition: a view and a login, no MCP tools at all, Calendar's Google scope", () => {
    const d = definitionOf({ default: calendar });
    expect("error" in d).toBe(false);
    expect(calendar.tools ?? []).toEqual([]);
    expect((d as typeof calendar).google).toEqual(["https://www.googleapis.com/auth/calendar.readonly"]);
    expect(typeof calendar.view).toBe("function");
    expect(typeof calendar.login).toBe("function");
  });
});

describe("Calendar's Connect: hiding, showing and linking accounts (D0081, D0082)", () => {
  /** A runner's store in a data folder, with Calendar's folder in it. */
  function store(g: ReturnType<typeof fakeGoogle>) {
    const data = folder();
    const accounts = new GoogleAccounts({ dataDir: data, fetcher: g.fetcher, wanted: () => [SCOPE, GMAIL_SCOPE], log: () => {} });
    return { data, dir: join(data, "plugins", "calendar"), accounts };
  }

  test("no account linked yet: Connect links one inline, with Cleat's client, and Calendar shows it", async () => {
    const g = fakeGoogle({ email: ME, calendars: { primary: { items: [] } } });
    const s = store(g);
    const l = loginContext(s.accounts, g, { id: "calendar", dataDir: s.dir, scopes: [SCOPE] });
    const said = await calendarLogin(l.ctx, g.fetcher);
    // Only the runner's link asks: how to sign in (Cleat's client offered).
    expect(l.asked).toEqual([{ q: "How should Cleat sign in to Google?", initial: "cleat", choices: ["cleat", "own"] }]);
    const consent = new URL(l.opened[0]!).searchParams;
    expect(consent.get("client_id")).toBe(CLEAT_CLIENT.clientId);
    // One consent for both plugins' scopes, the ones given before kept.
    expect(consent.get("scope")!.split(" ").sort()).toEqual(["email", "openid", GMAIL_SCOPE, SCOPE].sort());
    expect(consent.get("include_granted_scopes")).toBe("true");
    expect(readHidden(s.dir)).toEqual([]);
    expect(shown(readHidden(s.dir), await s.accounts.list())).toEqual([ME]);
    expect(said).toBe(`Calendar shows ${ME}: 0 events today.`);
    // The plugin's folder holds addresses only.
    expect(readFileSync(join(s.dir, SELECTION_FILE), "utf8")).not.toContain("refresh");
  });

  test("picks a linked account; one without Calendar access is asked for it only on a yes; hide takes one out", async () => {
    const g = fakeGoogle({ email: ME, calendars: { primary: { items: [] } } });
    const s = store(g);
    // Linked for Gmail only (Codes linked it first, with an own client).
    writeAccounts(s.data, withGrant([], ME, { clientId: "own-1", clientSecret: "own-secret", refreshToken: "r-old", scopes: [GMAIL_SCOPE] }));
    // No.
    const no = loginContext(s.accounts, g, { id: "calendar", dataDir: s.dir, scopes: [SCOPE], answers: ["", "no"] });
    expect(await calendarLogin(no.ctx, g.fetcher)).toBe(`Nothing changed: ${ME} has no Calendar access yet.`);
    expect(no.asked.map((a) => a.q)).toEqual(["Which account's calendar should Calendar show?", `${ME} hasn't given Cleat access to its calendar. Ask Google for it now?`]);
    expect(no.asked[0]!.choices).toEqual([`show:${ME}`, "link"]);
    expect(no.opened).toEqual([]);
    expect(readHidden(s.dir)).toEqual([]);
    expect(calendar.signedIn!({ id: "calendar", options: {}, dataDir: s.dir, googleAccounts: await s.accounts.list() })).toBe(false);
    // Yes: the same account and client, Calendar's scope added to what it gave.
    const yes = loginContext(s.accounts, g, { id: "calendar", dataDir: s.dir, scopes: [SCOPE], answers: ["", "yes"] });
    expect(await calendarLogin(yes.ctx, g.fetcher)).toContain(`Calendar shows ${ME}`);
    const consent = new URL(yes.opened[0]!).searchParams;
    expect([consent.get("client_id"), consent.get("login_hint"), consent.get("include_granted_scopes")]).toEqual(["own-1", ME, "true"]);
    expect(g.tokenPosts()[0]!.get("client_secret")).toBe("own-secret");
    expect(readAccounts(s.data)[0]!.grants.map((x) => x.scopes)).toEqual([[GMAIL_SCOPE, SCOPE].sort()]);
    expect(readHidden(s.dir)).toEqual([]);
    expect(calendar.signedIn!({ id: "calendar", options: {}, dataDir: s.dir, googleAccounts: await s.accounts.list() })).toBe(true);
    // Hide: asked from what it shows; the account stays linked.
    const hide = loginContext(s.accounts, g, { id: "calendar", dataDir: s.dir, scopes: [SCOPE], answers: [`hide:${ME}`] });
    expect(await calendarLogin(hide.ctx, g.fetcher)).toBe("Calendar shows no account now.");
    expect(hide.asked[0]).toMatchObject({ q: `Calendar shows ${ME}.`, choices: [`hide:${ME}`, "link"] });
    expect(readHidden(s.dir)).toEqual([ME]);
    expect((await s.accounts.list()).map((a) => a.email)).toEqual([ME]);
    expect(calendar.signedIn!({ id: "calendar", options: {}, dataDir: s.dir, googleAccounts: await s.accounts.list() })).toBe(false);
  });

  test("a linked account with Calendar access needs no Connect; hiding takes it out, showing brings it back", async () => {
    const g = fakeGoogle({ email: ME, calendars: { primary: { items: [] } } });
    const s = store(g);
    writeAccounts(s.data, withGrant([], ME, { clientId: "own-1", clientSecret: "own-secret", refreshToken: "r-1", scopes: [SCOPE] }));
    const signed = async () => calendar.signedIn!({ id: "calendar", options: {}, dataDir: s.dir, googleAccounts: await s.accounts.list() });
    const view = (google: PluginGoogle) => calendarView({ options: {}, dataDir: s.dir, signal: new AbortController().signal, google }, g.fetcher);
    // Linked, no accounts.json: signed in, and the view reads it.
    expect(await signed()).toBe(true);
    const before = staticGoogle(await s.accounts.list());
    expect((await view(before)).note).toBeUndefined();
    expect(before.asked).toEqual([[ME, SCOPE]]);
    // Hidden: not signed in, and left out.
    const hide = loginContext(s.accounts, g, { id: "calendar", dataDir: s.dir, scopes: [SCOPE], answers: [`hide:${ME}`] });
    expect(await calendarLogin(hide.ctx, g.fetcher)).toBe("Calendar shows no account now.");
    expect(await signed()).toBe(false);
    const hidden = staticGoogle(await s.accounts.list());
    expect(await view(hidden)).toEqual({ sections: [], note: NOT_SIGNED_IN });
    expect(hidden.asked).toEqual([]);
    // Shown again: no consent asked (it has Calendar access), and back in.
    const show = loginContext(s.accounts, g, { id: "calendar", dataDir: s.dir, scopes: [SCOPE], answers: [`show:${ME}`] });
    expect(await calendarLogin(show.ctx, g.fetcher)).toBe(`Calendar shows ${ME}: 0 events today.`);
    expect(show.asked).toEqual([{ q: "Which account's calendar should Calendar show?", initial: `show:${ME}`, choices: [`show:${ME}`, "link"] }]);
    expect(show.opened).toEqual([]);
    expect(readHidden(s.dir)).toEqual([]);
    expect(await signed()).toBe(true);
  });

  test("a plugin's login can't link scopes it didn't declare, nor get their tokens", async () => {
    const g = fakeGoogle();
    const s = store(g);
    const l = loginContext(s.accounts, g, { id: "calendar", dataDir: s.dir, scopes: [SCOPE] });
    expect(l.ctx.google.link({ scopes: [GMAIL_SCOPE] })).rejects.toThrow("is not in the plugin's google scopes");
    expect(l.ctx.google.token(ME, GMAIL_SCOPE)).rejects.toThrow("is not in the plugin's google scopes");
    expect(g.calls.filter((c) => c.url.href === TOKEN_URL)).toEqual([]);
  });
});

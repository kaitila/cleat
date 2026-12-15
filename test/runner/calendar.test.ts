// The built-in Calendar plugin (D0059): the Google Calendar API called directly, through a stubbed
// fetch; the sign-in's OAuth pieces; no Claude Code anywhere.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDays, calendarLogin, calendarsOf, calendarView, dateIn, midnightIn, NOT_SIGNED_IN, overlaps, plainText, whenOf } from "../../plugins/calendar/plugin";
import calendar from "../../plugins/calendar/plugin";
import { accessToken, authUrl, CLEAT_CLIENT, EVENTS_URL, forgetTokens, type Grant, GRANT_FILE, pkce, readGrant, TOKEN_URL, writeGrant } from "../../plugins/calendar/google";
import { cleanView, definitionOf } from "../../src/runner/plugins";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
beforeEach(() => forgetTokens());

function folder(): string {
  const d = mkdtempSync(join(tmpdir(), "cleat-calendar-"));
  dirs.push(d);
  return d;
}

const GRANT: Grant = { clientId: "client-1", clientSecret: "secret-1", refreshToken: "refresh-1" };

interface Call {
  url: URL;
  init?: RequestInit;
}

/** A fake Google: the token endpoint and events.list, each calendar's answer from `byCalendar`. */
function google(byCalendar: Record<string, { items?: unknown[]; timeZone?: string }>, o: { tokenStatus?: number; tokenError?: string } = {}) {
  const calls: Call[] = [];
  const fetcher = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.href === TOKEN_URL) {
      if (o.tokenStatus) return Response.json({ error: o.tokenError ?? "server_error" }, { status: o.tokenStatus });
      const body = new URLSearchParams(String(init?.body));
      if (body.get("grant_type") === "authorization_code") return Response.json({ access_token: "access-1", refresh_token: "refresh-new", expires_in: 3599 });
      return Response.json({ access_token: "access-1", expires_in: 3599 });
    }
    const m = url.pathname.match(/\/calendar\/v3\/calendars\/([^/]+)\/events$/);
    if (m) {
      if (new Headers(init?.headers).get("authorization") !== "Bearer access-1") return Response.json({ error: { message: "no auth" } }, { status: 401 });
      return Response.json(byCalendar[decodeURIComponent(m[1]!)] ?? { items: [] });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetcher, calls, events: () => calls.filter((c) => c.url.href.startsWith(EVENTS_URL)) };
}

function signedIn(): string {
  const d = folder();
  writeGrant(d, GRANT);
  return d;
}

const ctx = (dataDir: string, options: Record<string, unknown> = {}) => ({ options, dataDir, signal: new AbortController().signal });

describe("Calendar's view", () => {
  test("not signed in: no call, and the tab says how to sign in", async () => {
    const g = google({});
    const v = await calendarView(ctx(folder()), g.fetcher);
    expect(v).toEqual({ sections: [], note: NOT_SIGNED_IN });
    expect(NOT_SIGNED_IN).toContain("Connect beside Calendar in Settings → Plugins");
    expect(calendar.signedIn!({ id: "calendar", options: {}, dataDir: folder() })).toBe(false);
    expect(calendar.signedIn!({ id: "calendar", options: {}, dataDir: signedIn() })).toBe(true);
    expect(g.calls).toHaveLength(0);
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

  test("asks Google once for a token and once for the events, recurring ones expanded, around today", async () => {
    const now = new Date();
    const g = google({ primary: { items: [] } });
    await calendarView(ctx(signedIn()), g.fetcher, now);
    // One token refresh, one events.list on the primary calendar, from yesterday to three days on.
    expect(g.calls.map((c) => c.url.origin + c.url.pathname)).toEqual([TOKEN_URL, `${EVENTS_URL}/primary/events`]);
    const q = g.events()[0]!.url.searchParams;
    expect(q.get("singleEvents")).toBe("true");
    expect(q.get("orderBy")).toBe("startTime");
    expect(q.get("timeMin")).toBe(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toISOString());
    expect(q.get("timeMax")).toBe(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3).toISOString());
    const token = new URLSearchParams(String(g.calls[0]!.init?.body));
    expect(Object.fromEntries(token)).toEqual({ client_id: "client-1", client_secret: "secret-1", refresh_token: "refresh-1", grant_type: "refresh_token" });
  });

  test("the access token is kept until it nearly expires: a second view refreshes nothing", async () => {
    const g = google({ primary: { items: [] } });
    const d = signedIn();
    await calendarView(ctx(d), g.fetcher);
    await calendarView(ctx(d), g.fetcher);
    expect(g.calls.filter((c) => c.url.href === TOKEN_URL)).toHaveLength(1);
    expect(g.events()).toHaveLength(2);
    // An hour on, it is asked for again.
    await accessToken(g.fetcher, GRANT, undefined, Date.now() + 3600_000);
    expect(g.calls.filter((c) => c.url.href === TOKEN_URL)).toHaveLength(2);
  });





  test("a revoked sign-in says to sign in again; an API error says what Google said", async () => {
    const revoked = google({}, { tokenStatus: 400, tokenError: "invalid_grant" });
    expect(calendarView(ctx(signedIn()), revoked.fetcher)).rejects.toThrow("press Reconnect beside Calendar in Settings → Plugins");
    const failing = async (input: string | URL) =>
      String(input) === TOKEN_URL ? Response.json({ access_token: "access-1", expires_in: 3599 }) : Response.json({ error: { message: "Calendar usage limits exceeded." } }, { status: 403 });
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

  test("the definition: a view and a login, no MCP tools at all", () => {
    const d = definitionOf({ default: calendar });
    expect("error" in d).toBe(false);
    expect(calendar.tools ?? []).toEqual([]);
    expect(typeof calendar.view).toBe("function");
    expect(typeof calendar.login).toBe("function");
  });
});

describe("Calendar's sign-in", () => {
  test("the grant is kept readable by the person only, and read back", () => {
    const d = folder();
    const file = writeGrant(d, GRANT);
    expect(file).toBe(join(d, GRANT_FILE));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readGrant(d)).toEqual(GRANT);
    expect(readGrant(folder())).toBeNull();
  });

  test("the consent page asks read-only access, offline, with PKCE S256", async () => {
    const { verifier, challenge } = await pkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const expected = Buffer.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))).toString("base64url");
    expect(challenge).toBe(expected);
    const u = new URL(authUrl("client-1", "http://127.0.0.1:5555/", challenge, "st"));
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: "client-1",
      redirect_uri: "http://127.0.0.1:5555/",
      response_type: "code",
      scope: "https://www.googleapis.com/auth/calendar.readonly",
      access_type: "offline",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "st",
    });
  });

  /** The person signs in: Google sends the browser back to the loopback address with a code. */
  const signIn = async (url: string) => {
    const u = new URL(url);
    void fetch(`${u.searchParams.get("redirect_uri")}?state=${u.searchParams.get("state")}&code=code-1`).catch(() => {});
  };

  test("login: Cleat's own client by default (D0078): one choice, then only Google's account picker", async () => {
    const d = folder();
    const g = google({ primary: { items: [] } });
    const asked: { q: string; initial?: string; choices?: string[] }[] = [];
    let opened = "";
    const said = await calendarLogin(
      {
        id: "calendar",
        options: {},
        dataDir: d,
        signal: new AbortController().signal,
        input: async (q, o) => (asked.push({ q, initial: o?.initial, choices: o?.choices?.map((c) => c.value) }), ""),
        log: () => {},
        openUrl: async (url) => {
          opened = url;
          await signIn(url);
        },
      },
      g.fetcher,
    );
    // An empty answer takes the one offered: Cleat's client.
    expect(asked).toEqual([{ q: "How should Cleat sign in to Google?", initial: "cleat", choices: ["cleat", "own"] }]);
    expect(new URL(opened).searchParams.get("client_id")).toBe(CLEAT_CLIENT.clientId);
    const exchange = new URLSearchParams(String(g.calls.find((c) => c.url.href === TOKEN_URL)!.init?.body));
    expect(exchange.get("client_id")).toBe(CLEAT_CLIENT.clientId);
    expect(exchange.get("client_secret")).toBe(CLEAT_CLIENT.clientSecret);
    // The grant carries the client it was made with.
    expect(readGrant(d)).toEqual({ ...CLEAT_CLIENT, refreshToken: "refresh-new" });
    expect(said).toContain("signed in to Google Calendar");
  });

  test("login: a grant made with an own client keeps working, and Reconnect offers that client again", async () => {
    const d = signedIn();
    const g = google({ primary: { items: [] } });
    // The view refreshes with the grant's own client.
    await calendarView(ctx(d), g.fetcher);
    const refresh = new URLSearchParams(String(g.calls.find((c) => c.url.href === TOKEN_URL)!.init?.body));
    expect([refresh.get("client_id"), refresh.get("client_secret")]).toEqual(["client-1", "secret-1"]);
    const asked: { q: string; initial?: string }[] = [];
    await calendarLogin(
      {
        id: "calendar",
        options: {},
        dataDir: d,
        signal: new AbortController().signal,
        // Empty answers: the choice and the client ID offered are taken, and the secret is not asked again.
        input: async (q, o) => (asked.push({ q, initial: o?.initial }), ""),
        log: () => {},
        openUrl: signIn,
      },
      g.fetcher,
    );
    expect(asked).toEqual([
      { q: "How should Cleat sign in to Google?", initial: "own" },
      { q: "Your Google OAuth client ID (a Desktop app client; how: docs/plugins.md)", initial: "client-1" },
    ]);
    expect(readGrant(d)).toEqual({ clientId: "client-1", clientSecret: "secret-1", refreshToken: "refresh-new" });
  });

  test("login: the advanced choice asks for the person's own client, opens Google, takes the redirect on 127.0.0.1, keeps the refresh token", async () => {
    const d = folder();
    const g = google({ primary: { items: [] } });
    const asked: string[] = [];
    let opened = "";
    const said = await calendarLogin(
      {
        id: "calendar",
        options: {},
        dataDir: d,
        signal: new AbortController().signal,
        input: async (q, o) => (asked.push(`${q}${o?.secret ? " (secret)" : ""}`), o?.choices ? "own" : o?.secret ? "secret-9" : "client-9"),
        log: () => {},
        // The person signs in: Google sends the browser back to the loopback address with a code.
        openUrl: async (url) => {
          opened = url;
          const u = new URL(url);
          const back = new URL(u.searchParams.get("redirect_uri")!);
          expect(back.hostname).toBe("127.0.0.1");
          // A redirect for another sign-in is turned away.
          const wrong = await fetch(`${back.href}?state=other&code=x`);
          expect(await wrong.text()).toContain("not the one Cleat started");
          void fetch(`${back.href}?state=${u.searchParams.get("state")}&code=code-1`).catch(() => {});
        },
      },
      g.fetcher,
    );
    expect(asked).toEqual(["How should Cleat sign in to Google?", "Your Google OAuth client ID (a Desktop app client; how: docs/plugins.md)", "Its client secret (secret)"]);
    expect(new URL(opened).searchParams.get("client_id")).toBe("client-9");
    expect(readGrant(d)).toEqual({ clientId: "client-9", clientSecret: "secret-9", refreshToken: "refresh-new" });
    const exchange = new URLSearchParams(String(g.calls.find((c) => c.url.href === TOKEN_URL)!.init?.body));
    expect(exchange.get("grant_type")).toBe("authorization_code");
    expect(exchange.get("code")).toBe("code-1");
    expect(exchange.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(said).toContain("signed in to Google Calendar");
    expect(said).toContain("0 events today");
  });

  test("login: the client from options is used without asking; Google's denial is an error", async () => {
    const asked: string[] = [];
    const run = calendarLogin(
      {
        id: "calendar",
        options: { clientId: "opt-client", clientSecret: "opt-secret" },
        dataDir: folder(),
        signal: new AbortController().signal,
        input: async (q) => (asked.push(q), ""),
        log: () => {},
        openUrl: async (url) => {
          const u = new URL(url);
          void fetch(`${u.searchParams.get("redirect_uri")}?state=${u.searchParams.get("state")}&error=access_denied`).catch(() => {});
        },
      },
      google({}).fetcher,
    );
    expect(run).rejects.toThrow("access_denied");
    await run.catch(() => {});
    expect(asked).toEqual([]);
  });
});

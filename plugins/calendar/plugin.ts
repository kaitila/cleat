// Calendar: today as a timeline (D0060), read from the Google Calendar API directly (D0059): no
// Claude in between. Settings → Plugins → Connect (or `cleat plugin login calendar`) signs in once (D0077),
// with Cleat's own OAuth client or, chosen as the advanced way, the person's (D0078).
// A built-in plugin (docs/plugins.md): off until turned on in Settings or the config file.
import { definePlugin, type PluginEvent, type PluginLoginContext, type PluginPerson, type PluginView } from "../../src/plugin";
import { accessToken, authUrl, CLEAT_CLIENT, CLIENT_CHOICES, exchangeCode, type Fetch, isOwnClient, listEvents, loopback, ownClient, ownInOptions, pkce, readGrant, writeGrant } from "./google";

/** How long the sign-in waits for the person in the browser. */
export const LOGIN_WAIT_MS = 5 * 60_000;
export const NOT_SIGNED_IN = "Not signed in to Google Calendar: press Connect beside Calendar in Settings → Plugins.";

interface When {
  dateTime?: string;
  date?: string;
}
interface Attendee {
  email?: string;
  displayName?: string;
  self?: boolean;
  organizer?: boolean;
  optional?: boolean;
  /** A room or a thing, not a person. */
  resource?: boolean;
  responseStatus?: string;
}
interface CalendarEvent {
  id?: string;
  summary?: string;
  description?: string;
  status?: string;
  start?: When;
  end?: When;
  location?: string;
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  htmlLink?: string;
  eventType?: string;
  organizer?: { email?: string; displayName?: string; self?: boolean };
  attendees?: Attendee[];
}

/** The zone if it is one this runtime knows, else undefined (the runner's own). */
export function knownZone(zone: unknown): string | undefined {
  if (typeof zone !== "string" || !zone) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return undefined;
  }
}

/** The calendar date ("2026-11-27") of an instant in a zone (undefined: the runner's). */
export function dateIn(at: Date, zone?: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** The date `days` after a "YYYY-MM-DD" date. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/** The instant a "YYYY-MM-DD" date begins in a zone (undefined: the runner's). */
export function midnightIn(date: string, zone?: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  if (!zone) return new Date(y!, m! - 1, d!);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  const offset = (t: number) => {
    const p = Object.fromEntries(parts.formatToParts(t).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - t;
  };
  const guess = Date.UTC(y!, m! - 1, d!);
  return new Date(guess - offset(guess - offset(guess)));
}

/**
 * Whether an event runs on a "YYYY-MM-DD" day: it overlaps the day, so one that began earlier and
 * still runs (several days, overnight) counts too. An all-day event's end date is exclusive; one
 * with no end, or no length, counts on the day it starts.
 */
export function overlaps(e: CalendarEvent, day: string, zone?: string): boolean {
  if (!e.start?.dateTime) {
    const start = e.start?.date;
    if (!start) return false;
    const end = e.end?.date && e.end.date > start ? e.end.date : addDays(start, 1);
    return start <= day && day < end;
  }
  const from = midnightIn(day, zone).getTime();
  const to = midnightIn(addDays(day, 1), zone).getTime();
  const start = new Date(e.start.dateTime).getTime();
  const end = e.end?.dateTime ? new Date(e.end.dateTime).getTime() : start;
  return (start >= from && start < to) || (start < to && end > from);
}

const clock = (d: Date, zone?: string) => d.toLocaleTimeString([], { timeZone: zone, hour: "2-digit", minute: "2-digit", hour12: false });

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", amp: "&" };

/** Google's description, which may be HTML, as plain text: its line breaks and list items kept, a link's address after its words. */
export function plainText(html: string): string {
  return html
    .replace(/\r\n?/g, "\n")
    .replace(/<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_all, href: string, words: string) => {
      const shown = words.replace(/<\/?[a-z][^>]*>/gi, "").trim();
      return !/^https?:/i.test(href) || shown === href ? shown : shown ? `${shown} (${href})` : href;
    })
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<br\s*\/?>|<\/(?:p|div|ul|ol|h[1-6])>/gi, "\n")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    // In one pass, so "&amp;lt;" is "&lt;" and not "<".
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (all, dec?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? all;
      const code = dec ? Number(dec) : parseInt(hex!, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const ANSWERS: Record<string, { words: string; tone: PluginPerson["tone"]; order: number }> = {
  accepted: { words: "accepted", tone: "accent", order: 0 },
  tentative: { words: "maybe", tone: "muted", order: 1 },
  needsAction: { words: "no answer yet", tone: "muted", order: 2 },
  declined: { words: "declined", tone: "error", order: 3 },
};
const answerOf = (a: Attendee) => ANSWERS[a.responseStatus ?? "needsAction"] ?? ANSWERS.needsAction!;

/** Who takes part and what they answered: the organizer first, then by answer. Rooms are not people. */
export function peopleOf(e: CalendarEvent): PluginPerson[] {
  return (e.attendees ?? [])
    .filter((a) => !a.resource)
    .sort((a, b) => Number(b.organizer ?? false) - Number(a.organizer ?? false) || answerOf(a).order - answerOf(b).order)
    .map((a) => {
      const answer = answerOf(a);
      const name = a.displayName?.trim() || a.email || "(no name)";
      return { name: a.self ? `${name} (you)` : name, detail: [a.organizer ? "organizer" : "", a.optional ? "optional" : "", answer.words].filter(Boolean).join(", "), tone: answer.tone };
    });
}

const isLink = (s: string) => /^https?:\/\/\S+$/i.test(s);

/** When an event is, in words: its real times, with the date of an end that is on another day. */
export function whenOf(e: CalendarEvent, day: string, zone?: string): string {
  if (!e.start?.dateTime) return "All day";
  const at = (iso: string) => {
    const d = new Date(iso);
    const date = dateIn(d, zone) === day ? "" : `${d.toLocaleDateString("en-GB", { timeZone: zone, day: "numeric", month: "short" })} `;
    return `${date}${clock(d, zone)}`;
  };
  return e.end?.dateTime ? `${at(e.start.dateTime)}–${at(e.end.dateTime)}` : at(e.start.dateTime);
}

/**
 * One event of a "YYYY-MM-DD" day on the timeline, its part outside the day cut off (`meta` has its
 * real times). One that takes the whole day, such as the middle of a trip, is an all-day one.
 */
export function eventOf(e: CalendarEvent, day: string, id: string, zone?: string): PluginEvent {
  const from = midnightIn(day, zone).getTime();
  const to = midnightIn(addDays(day, 1), zone).getTime();
  const timed = e.start?.dateTime ? Date.parse(e.start.dateTime) : null;
  const ends = timed === null ? to : e.end?.dateTime ? Date.parse(e.end.dateTime) : timed;
  const start = Math.max(from, timed ?? from);
  const end = Math.max(start, Math.min(to, ends));
  const title = e.summary?.trim() || "(no title)";
  const when = whenOf(e, day, zone);
  const people = peopleOf(e);
  const location = e.location?.trim() ?? "";
  const others = (e.attendees ?? []).filter((a) => !a.self && !a.resource).length;
  const video = e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri ?? (isLink(location) ? location : undefined);
  const place = isLink(location) ? "" : location;
  const rooms = (e.attendees ?? []).filter((a) => a.resource).map((a) => a.displayName || a.email).filter(Boolean).join(", ");
  // With participants the organizer is among them, unless they don't take part.
  const organizer = e.organizer && !e.organizer.self && !e.attendees?.some((a) => a.organizer) ? (e.organizer.displayName ?? e.organizer.email ?? "") : "";
  const fields = [
    { label: "Where", text: place },
    { label: "Room", text: rooms === place ? "" : rooms },
    { label: "Organizer", text: organizer },
  ].filter((f) => f.text);
  const detail = [place, video ? "Video call" : "", others ? `${others} other${others === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
  const description = e.description ? plainText(e.description) : "";
  const links = [
    { label: "Join call", url: video },
    { label: "Open in Calendar", url: e.htmlLink },
  ].filter((l): l is { label: string; url: string } => Boolean(l.url));
  return {
    id,
    title,
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    ...(timed === null || (timed <= from && ends >= to) ? { allDay: true } : {}),
    meta: when,
    ...(detail ? { detail } : {}),
    ...(e.attendees?.some((a) => a.self && a.responseStatus === "declined") ? { tone: "muted" as const } : {}),
    ...(fields.length ? { fields } : {}),
    ...(people.length ? { people } : {}),
    ...(description ? { text: description } : {}),
    ...(links.length ? { links } : {}),
    task: `Prepare me for "${title}" (${day}, ${when}) in my calendar: who is attending, what I know about them and our last conversations, and anything I should read first.`,
  };
}

/** The calendars to show: `options.calendars` (ids, as Google's settings name them), else the primary one. */
export function calendarsOf(options: Record<string, unknown>): string[] {
  const c = options.calendars;
  const ids = Array.isArray(c) ? c.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
  return ids.length ? ids : ["primary"];
}

const byStart = (e: CalendarEvent) => new Date(e.start?.dateTime ?? `${e.start?.date ?? "9999-12-31"}T00:00:00`).getTime();

/** Today's timeline from the API, through `fetcher` (tests pass their own). */
export async function calendarView(
  ctx: { options: Record<string, unknown>; dataDir: string; signal: AbortSignal },
  fetcher: Fetch = fetch,
  now = new Date(),
): Promise<PluginView> {
  const grant = readGrant(ctx.dataDir);
  if (!grant) return { sections: [], note: NOT_SIGNED_IN };
  const token = await accessToken(fetcher, grant, ctx.signal);
  // From yesterday to two days on in the runner's time, so the calendar's today is inside it even
  // when its zone is a day apart from the runner's (WSL's TZ).
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3);
  const calendars = calendarsOf(ctx.options);
  const answers = await Promise.all(calendars.map((calendar) => listEvents<CalendarEvent>(fetcher, token, { calendar, timeMin: from, timeMax: to, signal: ctx.signal })));
  const zone = knownZone(answers[0]?.timeZone);
  const today = dateIn(now, zone);
  const events = answers
    // An event's id is its calendar's own: the same meeting can be in two of them.
    .flatMap((a, c) => a.items.map((e, i) => ({ e, id: `${calendars[c]}/${e.id ?? i}` })))
    .filter(({ e }) => e.status !== "cancelled" && e.eventType !== "workingLocation" && e.eventType !== "WORKING_LOCATION" && overlaps(e, today, zone))
    .sort((a, b) => byStart(a.e) - byStart(b.e));
  const start = midnightIn(today, zone);
  return {
    timeline: {
      title: start.toLocaleDateString("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long" }),
      start: start.toISOString(),
      end: midnightIn(addDays(today, 1), zone).toISOString(),
      timeZone: zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      events: events.map(({ e, id }) => eventOf(e, today, id, zone)),
      empty: "Nothing today.",
    },
    sections: [],
  };
}

/**
 * The sign-in: Cleat's OAuth client, or the person's own (from options, or chosen as the advanced way),
 * Google's consent page, the refresh token kept in dataDir.
 */
export async function calendarLogin(ctx: PluginLoginContext, fetcher: Fetch = fetch): Promise<string> {
  const saved = readGrant(ctx.dataDir);
  const before = isOwnClient(saved) ? saved : null;
  // An empty answer takes the one offered: the own client signed in with before, else Cleat's.
  const offered = before ? "own" : "cleat";
  const own =
    ownInOptions(ctx.options) ||
    ((await ctx.input("How should Cleat sign in to Google?", { initial: offered, choices: CLIENT_CHOICES })).trim().toLowerCase() || offered) === "own";
  const { clientId, clientSecret } = own ? await ownClient(ctx, before, "a Desktop app client") : CLEAT_CLIENT;
  const { verifier, challenge } = await pkce();
  const state = crypto.randomUUID();
  const back = loopback(state, AbortSignal.any([ctx.signal, AbortSignal.timeout(LOGIN_WAIT_MS)]));
  try {
    await ctx.openUrl(authUrl(clientId, back.redirectUri, challenge, state));
    ctx.log("Waiting for you to sign in in the browser…");
    const code = await back.code;
    const refreshToken = await exchangeCode(fetcher, { clientId, clientSecret, code, verifier, redirectUri: back.redirectUri });
    const file = writeGrant(ctx.dataDir, { clientId, clientSecret, refreshToken });
    const view = await calendarView({ options: ctx.options, dataDir: ctx.dataDir, signal: ctx.signal }, fetcher);
    const today = view.timeline?.events.length ?? 0;
    return `signed in to Google Calendar (kept in ${file}): ${today} event${today === 1 ? "" : "s"} today`;
  } finally {
    back.stop();
  }
}

export default definePlugin({
  title: "Calendar",
  icon: "calendar",
  hotkey: "CommandOrControl+Alt+C",
  // A plain API call is cheap: worked out again every two minutes while the tab is looked at.
  refreshMs: 2 * 60_000,
  view: (ctx) => calendarView(ctx),
  login: (ctx) => calendarLogin(ctx),
  signedIn: (ctx) => readGrant(ctx.dataDir) !== null,
});

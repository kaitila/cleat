// Calendar: today as a timeline (D0060), read from the Google Calendar API directly (D0059): no
// Claude in between. The Google accounts are the runner's (D0081), linked once in Settings → Accounts.
// Calendar shows every linked account that has given it access (D0082), save the ones the person hid
// (accounts.json in its folder keeps those), so linking an account is all it takes. Connect beside
// Calendar (or `cleat plugin login calendar`) hides or shows one, or links another (D0077).
// A built-in plugin (docs/plugins.md): off until turned on in Settings or the config file.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { definePlugin, type GoogleAccount, type PluginEvent, type PluginGoogle, type PluginLoginContext, type PluginPerson, type PluginView } from "../../src/plugin";
import { type Fetch, listEvents, SCOPE } from "./google";

export const NOT_SIGNED_IN = "No Google account with Calendar access yet: link one in Settings → Accounts.";
/** The file in the plugin's data folder: the addresses of the linked accounts the person hid. */
export const SELECTION_FILE = "accounts.json";

const addresses = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.includes("@")).map((x) => x.toLowerCase()))] : [];

/** The accounts the person hid from Calendar, by address; none when there is no file (or it is not one). */
export function readHidden(dataDir: string): string[] {
  const file = join(dataDir, SELECTION_FILE);
  if (!existsSync(file)) return [];
  try {
    return addresses((JSON.parse(readFileSync(file, "utf8")) as { hidden?: unknown }).hidden);
  } catch {
    return [];
  }
}

/** Saves which accounts Calendar leaves out: addresses only, never a token. */
export function writeHidden(dataDir: string, emails: string[]): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, SELECTION_FILE), JSON.stringify({ hidden: [...new Set(emails)] }, null, 2) + "\n");
}

/** The linked accounts Calendar shows: each that has given it access and isn't hidden. */
export const shown = (hidden: string[], linked: GoogleAccount[]) => linked.filter((a) => a.scopes.includes(SCOPE) && !hidden.includes(a.email)).map((a) => a.email);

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

/** Today's timeline from the API, for each account picked, through `fetcher` (tests pass their own). */
export async function calendarView(
  ctx: { options: Record<string, unknown>; dataDir: string; signal: AbortSignal; google: PluginGoogle },
  fetcher: Fetch = fetch,
  now = new Date(),
): Promise<PluginView> {
  // An account removed in Settings is left out, though still picked: it is gone, and so are its tokens.
  const picked = shown(readHidden(ctx.dataDir), await ctx.google.accounts());
  if (!picked.length) return { sections: [], note: NOT_SIGNED_IN };
  // From yesterday to two days on in the runner's time, so the calendar's today is inside it even
  // when its zone is a day apart from the runner's (WSL's TZ).
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3);
  const calendars = calendarsOf(ctx.options);
  const reads = picked.flatMap((email) => calendars.map((calendar) => ({ email, calendar })));
  const answers = await Promise.allSettled(
    reads.map(async ({ email, calendar }) => listEvents<CalendarEvent>(fetcher, await ctx.google.token(email, SCOPE), { calendar, timeMin: from, timeMax: to, signal: ctx.signal })),
  );
  const failed = answers.flatMap((a, i) => (a.status === "rejected" ? [{ ...reads[i]!, why: a.reason instanceof Error ? a.reason.message : String(a.reason) }] : []));
  // Nothing read at all: the tab says why.
  if (failed.length === reads.length) throw new Error(failed[0]!.why);
  const read = answers.flatMap((a, i) => (a.status === "fulfilled" ? [{ ...reads[i]!, answer: a.value }] : []));
  const zone = knownZone(read[0]?.answer.timeZone);
  const today = dateIn(now, zone);
  const several = picked.length > 1;
  const events = read
    // An event's id is its calendar's own: the same meeting can be in two of them.
    .flatMap((r) => r.answer.items.map((e, i) => ({ e, id: `${several ? `${r.email}/` : ""}${r.calendar}/${e.id ?? i}` })))
    .filter(({ e }) => e.status !== "cancelled" && e.eventType !== "workingLocation" && e.eventType !== "WORKING_LOCATION" && overlaps(e, today, zone))
    .sort((a, b) => byStart(a.e) - byStart(b.e));
  const start = midnightIn(today, zone);
  const note = failed.map((f) => `Couldn't read ${f.calendar === "primary" ? f.email : `${f.calendar} (${f.email})`}: ${f.why}`).join(" · ");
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
    ...(note ? { note } : {}),
  };
}

const YES_NO = [
  { value: "yes", label: "Yes, open Google's consent page" },
  { value: "no", label: "Not now" },
];

/**
 * Connect beside Calendar (D0082): Calendar shows every linked account with Calendar access already, so
 * this only hides one, shows a hidden one again, gives an account Calendar access (incremental consent,
 * only on the person's yes) or links another (the runner's sign-in, in this same dialog).
 */
export async function calendarLogin(ctx: PluginLoginContext, fetcher: Fetch = fetch): Promise<string> {
  const linked = await ctx.google.accounts();
  const hidden = readHidden(ctx.dataDir);
  const now = shown(hidden, linked);
  let what = "link";
  if (linked.length) {
    const choices = [
      ...linked.map((a) =>
        now.includes(a.email)
          ? { value: `hide:${a.email}`, label: `Hide ${a.email}` }
          : { value: `show:${a.email}`, label: `Show ${a.email}${a.scopes.includes(SCOPE) ? "" : " (Google asks for Calendar access)"}` },
      ),
      { value: "link", label: "Link another Google account" },
    ];
    const initial = choices.find((c) => c.value.startsWith("show:"))?.value ?? choices[0]!.value;
    what = (await ctx.input(now.length ? `Calendar shows ${now.join(", ")}.` : "Which account's calendar should Calendar show?", { initial, choices })).trim() || initial;
  }
  let email: string;
  if (what.startsWith("hide:")) {
    const gone = what.slice("hide:".length);
    writeHidden(ctx.dataDir, [...hidden, gone]);
    const left = shown([...hidden, gone], linked);
    return left.length ? `Calendar shows ${left.join(", ")}.` : `Calendar shows no account now.`;
  } else if (what.startsWith("show:")) {
    email = what.slice("show:".length);
    const account = linked.find((a) => a.email === email);
    if (!account) throw new Error(`${email} is not a linked Google account`);
    if (!account.scopes.includes(SCOPE)) {
      const ok = (await ctx.input(`${email} hasn't given Cleat access to its calendar. Ask Google for it now?`, { initial: "yes", choices: YES_NO })).trim() || "yes";
      if (ok !== "yes") return `Nothing changed: ${email} has no Calendar access yet.`;
      const added = await ctx.google.link({ email, scopes: [SCOPE] });
      if (!added.scopes.includes(SCOPE)) throw new Error(`Google didn't give Calendar access for ${added.email}`);
      email = added.email;
    }
  } else if (what === "link") {
    const added = await ctx.google.link({ scopes: [SCOPE] });
    if (!added.scopes.includes(SCOPE)) throw new Error(`Google didn't give Calendar access for ${added.email}`);
    email = added.email;
  } else throw new Error(`"${what}" is not one of the choices`);
  const nextHidden = hidden.filter((e) => e !== email);
  writeHidden(ctx.dataDir, nextHidden);
  const view = await calendarView({ options: ctx.options, dataDir: ctx.dataDir, signal: ctx.signal, google: ctx.google }, fetcher);
  const today = view.timeline?.events.length ?? 0;
  return `Calendar shows ${shown(nextHidden, await ctx.google.accounts()).join(", ")}: ${today} event${today === 1 ? "" : "s"} today.`;
}

export default definePlugin({
  title: "Calendar",
  about: "Today's meetings, from your Google Calendar",
  icon: "calendar",
  hotkey: "CommandOrControl+Alt+C",
  // Through the runner's linked Google accounts (D0081): no MCP tools at all.
  google: [SCOPE],
  // A plain API call is cheap: worked out again every two minutes while the tab is looked at.
  refreshMs: 2 * 60_000,
  view: (ctx) => calendarView(ctx),
  login: (ctx) => calendarLogin(ctx),
  signedIn: (ctx) => shown(readHidden(ctx.dataDir), ctx.googleAccounts).length > 0,
});

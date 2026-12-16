// The Google Calendar API, called directly (D0059): events.list with plain fetch and an access token
// from the runner's Google accounts (ctx.google, D0081). No Claude Code in between, so a view takes a
// fraction of a second. The sign-in, the refresh tokens and their clients are the runner's, never here.

export const EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars";
export const SCOPE = "https://www.googleapis.com/auth/calendar.readonly";

export interface Fetch {
  (input: string | URL, init?: RequestInit): Promise<Response>;
}

/** One page of events.list on a calendar, recurring events expanded, in start order. */
export async function listEvents<E>(
  fetcher: Fetch,
  token: string,
  o: { calendar?: string; timeMin: Date; timeMax: Date; signal?: AbortSignal },
): Promise<{ items: E[]; timeZone?: string }> {
  const u = new URL(`${EVENTS_URL}/${encodeURIComponent(o.calendar ?? "primary")}/events`);
  u.search = new URLSearchParams({
    timeMin: o.timeMin.toISOString(),
    timeMax: o.timeMax.toISOString(),
    singleEvents: "true",
    orderBy: "startTime",
    maxResults: "250",
  }).toString();
  const res = await fetcher(u, { headers: { authorization: `Bearer ${token}` }, signal: o.signal });
  const json = (await res.json().catch(() => ({}))) as { items?: E[]; timeZone?: string; error?: { message?: string } };
  if (!res.ok) throw new Error(`Google Calendar answered ${res.status}${json.error?.message ? `: ${json.error.message}` : ""}`);
  return { items: json.items ?? [], ...(json.timeZone ? { timeZone: json.timeZone } : {}) };
}

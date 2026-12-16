// The Gmail API, called directly (D0076) with an access token from the runner's linked Google accounts
// (ctx.google, D0081), as Calendar calls its API (D0059): the inbox's last few minutes, each message
// whole (format=raw) for mime.ts to read.
import type { Fetch } from "../calendar/google";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_URL = "https://gmail.googleapis.com/gmail/v1/users/me";

export interface RawMessage {
  /** The message's id in its inbox. */
  id: string;
  /** When the inbox got it. */
  at: Date;
  /** The whole message, or null when only the id is wanted (it was read before). */
  raw: Uint8Array | null;
}

async function call<T>(fetcher: Fetch, token: string, path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetcher(`${GMAIL_URL}${path}`, { headers: { authorization: `Bearer ${token}` }, signal });
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(`Gmail answered ${res.status}${json.error?.message ? `: ${json.error.message}` : ""}`);
  return json;
}

/** The signed-in account's address. */
export async function gmailAddress(fetcher: Fetch, token: string, signal?: AbortSignal): Promise<string> {
  const json = await call<{ emailAddress?: string }>(fetcher, token, "/profile", signal);
  if (!json.emailAddress) throw new Error("Gmail gave no address for the account");
  return json.emailAddress.toLowerCase();
}

/**
 * The inbox's messages since `since`, newest first, at most `max`: the ones `known` has (read before)
 * without their content, the others whole. Spam and trash are left out, so a link in spam is never offered.
 */
export async function gmailRecent(
  fetcher: Fetch,
  token: string,
  o: { since: Date; max?: number; known?: (id: string) => Date | undefined; signal?: AbortSignal },
): Promise<RawMessage[]> {
  const q = `in:inbox after:${Math.floor(o.since.getTime() / 1000)}`;
  const list = await call<{ messages?: { id: string }[] }>(fetcher, token, `/messages?${new URLSearchParams({ q, maxResults: String(o.max ?? 20) })}`, o.signal);
  const ids = (list.messages ?? []).map((m) => m.id).filter((id) => /^[\w-]+$/.test(id));
  const messages = await Promise.all(
    ids.map(async (id): Promise<RawMessage | null> => {
      // Read before: a message never changes, so only its id is needed.
      const at = o.known?.(id);
      if (at) return { id, at, raw: null };
      const m = await call<{ raw?: string; internalDate?: string }>(fetcher, token, `/messages/${id}?format=raw`, o.signal);
      if (typeof m.raw !== "string") return null;
      return { id, at: new Date(Number(m.internalDate ?? 0)), raw: new Uint8Array(Buffer.from(m.raw, "base64url")) };
    }),
  );
  return messages.filter((m): m is RawMessage => m !== null && m.at.getTime() >= o.since.getTime()).sort((a, b) => b.at.getTime() - a.at.getTime());
}

// Codes: the sign-in codes and links of the last few minutes from every inbox you connect (D0076),
// newest first; a click copies a code or opens a link. Gmail accounts through the Gmail API with your
// own OAuth client (as Calendar, D0059), IMAP inboxes with an app password. Plain rules find the codes:
// no model reads your mail. Codes are kept in memory only, never on disk (`keep: false`).
// A built-in plugin (docs/plugins.md): off until turned on. Settings → Plugins → Connect (or
// `cleat plugin login codes`) adds an inbox (D0077).
import { definePlugin, type PluginLoginContext, type PluginRow, type PluginView } from "../../src/plugin";
import { join } from "node:path";
import { accessToken, authUrl, exchangeCode, type Fetch, loopback, pkce, readGrant } from "../calendar/google";
import { extract, type Found } from "./extract";
import { GMAIL_SCOPE, gmailAddress, gmailRecent, type RawMessage } from "./gmail";
import { imapRecent, type ImapServer } from "./imap";
import { guessServer, type Inbox, parseServer, readInboxes, withInbox, writeInboxes } from "./inboxes";
import { parseMail } from "./mime";

export const NOT_SET_UP = "No inbox connected yet: press Connect beside Codes in Settings → Plugins to add one.";
/** How far back it looks, by default and at most, in minutes. */
export const DEFAULT_MINUTES = 15;
export const MAX_MINUTES = 24 * 60;
/** A code this new is in the accent; one this old is muted (most are good for ten minutes). */
export const NEW_MS = 2 * 60_000;
export const OLD_MS = 10 * 60_000;
/** How long the sign-in waits for the person in the browser, and how long one inbox may take. */
export const LOGIN_WAIT_MS = 5 * 60_000;
export const INBOX_TIMEOUT_MS = 20_000;

/** What a message gave, by inbox and message id: in memory only, so a message is read once. */
interface Seen {
  at: Date;
  from: string;
  subject: string;
  found: Found;
}
const seen = new Map<string, Seen>();

/**
 * Each inbox's last check (by its kind, address and secret, so one added again with a new password starts
 * afresh): an IMAP inbox is signed in to at most every IMAP_EVERY_MS, and one that failed is left alone a
 * while, longer when its sign-in was refused, so a wrong password never signs in again and again.
 */
interface Checked {
  at: number;
  keys: string[];
  error: string | null;
}
const checked = new Map<string, Checked>();
export const IMAP_EVERY_MS = 30_000;
export const FAILED_WAIT_MS = 2 * 60_000;
export const REFUSED_WAIT_MS = 15 * 60_000;
/** An error that says the sign-in itself was refused: trying again soon won't help, and providers lock accounts for it. */
const REFUSED = /authenticat|credential|password|login|logon|revoked|expired|invalid_grant|unauthori[sz]ed|\b401\b/i;

/** Forgets every message read and every inbox checked (tests). */
export function forgetSeen(): void {
  seen.clear();
  checked.clear();
}

/** How the view reaches the inboxes: tests pass their own. */
export interface Reach {
  fetcher: Fetch;
  imap: (server: ImapServer, login: { user: string; password: string }, o: Parameters<typeof imapRecent>[2]) => Promise<RawMessage[]>;
}
const REAL: Reach = { fetcher: fetch, imap: imapRecent };

/** How many minutes back: `options.minutes`, within 1 and MAX_MINUTES. */
export function minutesOf(options: Record<string, unknown>): number {
  const m = options.minutes;
  return typeof m === "number" && Number.isFinite(m) ? Math.min(MAX_MINUTES, Math.max(1, Math.round(m))) : DEFAULT_MINUTES;
}

/** One inbox's messages since `since`, each read once and what it gave kept in memory. */
async function inboxMail(inbox: Inbox, since: Date, signal: AbortSignal, reach: Reach): Promise<(Seen & { key: string })[]> {
  const keyOf = (id: string) => `${inbox.kind}:${inbox.email}\n${id}`;
  const known = (id: string) => seen.get(keyOf(id))?.at;
  const o = { since, known, signal: AbortSignal.any([signal, AbortSignal.timeout(INBOX_TIMEOUT_MS)]) };
  const messages =
    inbox.kind === "gmail"
      ? await gmailRecent(reach.fetcher, await accessToken(reach.fetcher, inbox, o.signal, Date.now(), "codes"), o)
      : await reach.imap({ host: inbox.host, port: inbox.port, tls: true }, { user: inbox.user, password: inbox.password }, o);
  return messages.flatMap((m) => {
    const key = keyOf(m.id);
    if (m.raw) {
      const mail = parseMail(m.raw);
      seen.set(key, { at: m.at, from: mail.from || mail.address || "(unknown sender)", subject: mail.subject, found: extract(mail) });
    }
    const s = seen.get(key);
    return s ? [{ ...s, key }] : [];
  });
}

/** One inbox checked, unless it was checked too lately (IMAP) or failed lately: then what it gave or said last. */
async function checkInbox(inbox: Inbox, since: Date, signal: AbortSignal, reach: Reach, now: number): Promise<(Seen & { key: string })[]> {
  const secret = inbox.kind === "gmail" ? inbox.refreshToken : inbox.password;
  const id = `${inbox.kind}:${inbox.email}:${Bun.hash(secret).toString(36)}`;
  const last = checked.get(id);
  if (last && last.error !== null) {
    const wait = REFUSED.test(last.error) ? REFUSED_WAIT_MS : FAILED_WAIT_MS;
    if (now - last.at < wait) throw new Error(`${last.error} (trying again in ${Math.max(1, Math.ceil((last.at + wait - now) / 60_000))} min)`);
  } else if (last && inbox.kind === "imap" && now - last.at < IMAP_EVERY_MS) {
    return last.keys.flatMap((key) => {
      const s = seen.get(key);
      return s && s.at.getTime() >= since.getTime() ? [{ ...s, key }] : [];
    });
  }
  try {
    const mail = await inboxMail(inbox, since, signal, reach);
    checked.set(id, { at: now, keys: mail.map((m) => m.key), error: null });
    return mail;
  } catch (e) {
    checked.set(id, { at: now, keys: [], error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

const clock = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

/** The view: every inbox's codes and links, newest first, and a line for each inbox that failed. */
export async function codesView(ctx: { options: Record<string, unknown>; dataDir: string; signal: AbortSignal }, reach: Reach = REAL, now = Date.now()): Promise<PluginView> {
  const inboxes = readInboxes(ctx.dataDir);
  if (!inboxes.length) return { sections: [], note: NOT_SET_UP };
  const minutes = minutesOf(ctx.options);
  const since = new Date(now - minutes * 60_000);
  const results = await Promise.allSettled(inboxes.map((inbox) => checkInbox(inbox, since, ctx.signal, reach, now)));
  // Old ones go: nothing is kept longer than it is shown.
  for (const [key, s] of seen) if (s.at.getTime() < since.getTime()) seen.delete(key);
  const several = inboxes.length > 1;
  const mail = results
    .flatMap((r, i) => (r.status === "fulfilled" ? r.value.map((m) => ({ ...m, inbox: inboxes[i]!.email })) : []))
    .filter((m) => m.found.code || m.found.link)
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  const rows: PluginRow[] = [];
  const shown = new Set<string>();
  for (const m of mail) {
    const age = now - m.at.getTime();
    const tone = age < NEW_MS ? ("accent" as const) : age > OLD_MS ? ("muted" as const) : undefined;
    const where = several ? ` · ${m.inbox}` : "";
    const meta = clock(m.at);
    // The same mail forwarded to two inboxes is one code.
    const code = m.found.copy && `${m.from}\n${m.found.copy}`;
    if (m.found.code && m.found.copy && !shown.has(code!)) {
      shown.add(code!);
      rows.push({ title: m.found.code, detail: `${m.from}${where}`, meta, copy: m.found.copy, ...(tone ? { tone } : {}) });
    }
    if (m.found.link && !shown.has(m.found.link.url)) {
      shown.add(m.found.link.url);
      const words = m.found.link.label && m.found.link.label.length <= 60 ? m.found.link.label : "Sign-in link";
      rows.push({ title: `${m.from}: ${words}`, detail: `${m.subject || "(no subject)"}${where}`, meta, url: m.found.link.url, copy: m.found.link.url, ...(tone ? { tone } : {}) });
    }
  }
  const failed = results.flatMap((r, i) => (r.status === "rejected" ? [{ title: inboxes[i]!.email, detail: r.reason instanceof Error ? r.reason.message : String(r.reason), tone: "error" as const }] : []));
  return {
    sections: [
      { rows, empty: `No sign-in codes in the last ${minutes} minutes.` },
      ...(failed.length ? [{ title: "Couldn't read", rows: failed }] : []),
    ],
    note: `${inboxes.length} inbox${inboxes.length === 1 ? "" : "es"} · the last ${minutes} minutes · click a code to copy it`,
  };
}

const kindName = (i: Inbox) => (i.kind === "gmail" ? "Gmail" : "IMAP");
const listed = (inboxes: Inbox[]) => (inboxes.length ? inboxes.map((i) => `${i.email} (${kindName(i)})`).join(", ") : "none");

/** Adds a Gmail account: the person's OAuth client, Google's consent page, its refresh token saved. */
async function addGmail(ctx: PluginLoginContext, fetcher: Fetch): Promise<string> {
  const inboxes = readInboxes(ctx.dataDir);
  // The client of a Gmail inbox added before, else Calendar's (one client can do both): asked only when there is neither.
  const before = inboxes.find((i) => i.kind === "gmail") ?? readGrant(join(ctx.dataDir, "..", "calendar"));
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");
  const clientId =
    str(ctx.options.clientId) ||
    before?.clientId ||
    (await ctx.input("Your Google OAuth client ID (a Desktop app client with the Gmail API on; how: docs/plugins.md)")).trim();
  if (before?.clientId === clientId && !str(ctx.options.clientId)) ctx.log(`Using the OAuth client you signed in with before (${clientId.slice(0, 12)}…).`);
  if (!clientId) throw new Error("no client ID given");
  const clientSecret = str(ctx.options.clientSecret) || (before?.clientId === clientId ? before.clientSecret : "") || (await ctx.input("Its client secret", { secret: true })).trim();
  if (!clientSecret) throw new Error("no client secret given");
  const { verifier, challenge } = await pkce();
  const state = crypto.randomUUID();
  const back = loopback(state, AbortSignal.any([ctx.signal, AbortSignal.timeout(LOGIN_WAIT_MS)]), "codes", "Signed in: Cleat's Codes can read this inbox's recent mail now.");
  try {
    // The account picker each time, so a second account can be added.
    await ctx.openUrl(authUrl(clientId, back.redirectUri, challenge, state, GMAIL_SCOPE, "select_account consent"));
    ctx.log("Waiting for you to sign in in the browser…");
    const code = await back.code;
    const refreshToken = await exchangeCode(fetcher, { clientId, clientSecret, code, verifier, redirectUri: back.redirectUri });
    const grant = { clientId, clientSecret, refreshToken };
    const email = await gmailAddress(fetcher, await accessToken(fetcher, grant, ctx.signal, Date.now(), "codes"), ctx.signal);
    const next = withInbox(readInboxes(ctx.dataDir), { kind: "gmail", email, ...grant });
    writeInboxes(ctx.dataDir, next);
    return `added ${email} (Gmail). Inboxes: ${listed(next)}`;
  } finally {
    back.stop();
  }
}

/** Adds an IMAP inbox: its server, user name and app password, tried before they are saved. */
async function addImap(ctx: PluginLoginContext, imap: Reach["imap"]): Promise<string> {
  const email = (await ctx.input("The inbox's address")).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`"${email}" is not an email address`);
  // An empty answer takes the one offered.
  const guess = guessServer(email);
  const server = parseServer((await ctx.input("Its IMAP server (host, or host:port; TLS on 993 by default)", { initial: guess })).trim() || guess);
  if (!server) throw new Error("that is not a server's name");
  const user = (await ctx.input("Its user name", { initial: email })).trim() || email;
  const password = await ctx.input("An app password for it (made in the account's security settings: iCloud, Fastmail, Yahoo and others)", { secret: true });
  if (!password) throw new Error("no password given");
  ctx.log(`Trying ${server.host}:${server.port}…`);
  await imap({ ...server, tls: true }, { user, password }, { since: new Date(Date.now() - 60_000), signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(INBOX_TIMEOUT_MS)]) });
  const next = withInbox(readInboxes(ctx.dataDir), { kind: "imap", email, host: server.host, port: server.port, user, password });
  writeInboxes(ctx.dataDir, next);
  return `added ${email} (IMAP, ${server.host}). Inboxes: ${listed(next)}`;
}

/** Removes an inbox by its address. */
async function removeInbox(ctx: PluginLoginContext): Promise<string> {
  const inboxes = readInboxes(ctx.dataDir);
  if (!inboxes.length) return "no inboxes to remove";
  const email = (await ctx.input("Which inbox should go?", { choices: inboxes.map((i) => ({ value: i.email, label: `${i.email} (${kindName(i)})` })) })).trim().toLowerCase();
  const next = inboxes.filter((i) => i.email !== email);
  if (next.length === inboxes.length) throw new Error(`no inbox is ${email}`);
  writeInboxes(ctx.dataDir, next);
  return `removed ${email}. Inboxes: ${listed(next)}`;
}

/** Connect in Settings (or `cleat plugin login codes`): adds an inbox, Gmail or IMAP, or removes one. Each run adds one more. */
export async function codesLogin(ctx: PluginLoginContext, reach: Reach = REAL): Promise<string> {
  const inboxes = readInboxes(ctx.dataDir);
  ctx.log(`Inboxes now: ${listed(inboxes)}`);
  const choices = [
    { value: "gmail", label: "Add a Gmail account" },
    { value: "imap", label: "Add another inbox over IMAP" },
    ...(inboxes.length ? [{ value: "remove", label: "Remove an inbox" }] : []),
  ];
  const what = (await ctx.input("What would you like to do?", { initial: "gmail", choices })).trim().toLowerCase();
  if (what === "gmail" || what === "g") return addGmail(ctx, reach.fetcher);
  if (what === "imap" || what === "i") return addImap(ctx, reach.imap);
  if (what === "remove" || what === "r") return removeInbox(ctx);
  throw new Error(`"${what}" is not gmail, imap or remove`);
}

export default definePlugin({
  title: "Codes",
  icon: "mail",
  hotkey: "CommandOrControl+Alt+O",
  // Cheap API calls, and codes are good for minutes: worked out again every 15 s while the tab is looked at.
  refreshMs: 15_000,
  // Codes and sign-in links are never written to disk.
  keep: false,
  view: (ctx) => codesView(ctx),
  login: (ctx) => codesLogin(ctx),
  signedIn: (ctx) => readInboxes(ctx.dataDir).length > 0,
});

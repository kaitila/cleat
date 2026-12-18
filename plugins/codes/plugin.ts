// Codes: the sign-in codes and links of the last few minutes from every inbox you connect (D0076),
// newest first; a click copies a code or opens a link. Gmail through the Gmail API, from the Google
// accounts linked in Settings → Accounts (the runner's, D0081), IMAP inboxes with an app password. Plain
// rules find the codes: no model reads your mail. Codes are kept in memory only, never on disk
// (`keep: false`). A built-in plugin (docs/plugins.md): off until turned on. Every linked account with
// Gmail access is read with nothing to add (D0082); Choose… in its Settings row (or `cleat plugin login
// codes`, D0077) adds an IMAP inbox, a linked account not read yet or a new one, or stops reading one.
import { definePlugin, type GoogleAccount, type PluginGoogle, type PluginLoginContext, type PluginRow, type PluginView } from "../../src/plugin";
import type { Fetch } from "../calendar/google";
import { extract, type Found } from "./extract";
import { GMAIL_SCOPE, gmailAddress, gmailRecent, type RawMessage } from "./gmail";
import { imapRecent, type ImapServer } from "./imap";
import { guessServer, type Inbox, inboxesRead, parseServer, readInboxes, withInbox, writeInboxes } from "./inboxes";
import { parseMail } from "./mime";

export const NOT_SET_UP = "No inbox yet: link a Google account in Settings → Accounts, or add an IMAP inbox with Connect beside Codes.";
/** How far back it looks, by default and at most, in minutes. */
export const DEFAULT_MINUTES = 15;
export const MAX_MINUTES = 24 * 60;
/** A code this new is in the accent; one this old is muted (most are good for ten minutes). */
export const NEW_MS = 2 * 60_000;
export const OLD_MS = 10 * 60_000;
/** How long one inbox may take. */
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
// fetch looked up on each call, not kept from the module's load.
const REAL: Reach = { fetcher: (input, init) => fetch(input, init), imap: imapRecent };

/** How many minutes back: `options.minutes`, within 1 and MAX_MINUTES. */
export function minutesOf(options: Record<string, unknown>): number {
  const m = options.minutes;
  return typeof m === "number" && Number.isFinite(m) ? Math.min(MAX_MINUTES, Math.max(1, Math.round(m))) : DEFAULT_MINUTES;
}

/** One inbox's messages since `since`, each read once and what it gave kept in memory. */
async function inboxMail(inbox: Inbox, since: Date, signal: AbortSignal, reach: Reach, google: PluginGoogle): Promise<(Seen & { key: string })[]> {
  const keyOf = (id: string) => `${inbox.kind}:${inbox.email}\n${id}`;
  const known = (id: string) => seen.get(keyOf(id))?.at;
  const o = { since, known, signal: AbortSignal.any([signal, AbortSignal.timeout(INBOX_TIMEOUT_MS)]) };
  const messages =
    inbox.kind === "gmail"
      ? await gmailRecent(reach.fetcher, await google.token(inbox.email, GMAIL_SCOPE), o)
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

/**
 * One inbox checked, unless it was checked too lately (IMAP) or failed lately: then what it gave or said
 * last. `linked`: a Gmail inbox's account, whose linking time stands in for a password (linked again, it
 * starts afresh).
 */
async function checkInbox(inbox: Inbox, since: Date, signal: AbortSignal, reach: Reach, now: number, google: PluginGoogle, linked?: GoogleAccount): Promise<(Seen & { key: string })[]> {
  const secret = inbox.kind === "gmail" ? (linked?.linkedAt ?? "") : inbox.password;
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
    const mail = await inboxMail(inbox, since, signal, reach, google);
    checked.set(id, { at: now, keys: mail.map((m) => m.key), error: null });
    return mail;
  } catch (e) {
    checked.set(id, { at: now, keys: [], error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

const clock = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

/** The view: every inbox's codes and links, newest first, and a line for each inbox that failed. */
export async function codesView(
  ctx: { options: Record<string, unknown>; dataDir: string; signal: AbortSignal; google: PluginGoogle },
  reach: Reach = REAL,
  now = Date.now(),
): Promise<PluginView> {
  const accounts = await ctx.google.accounts();
  const inboxes = inboxesRead(readInboxes(ctx.dataDir), accounts, GMAIL_SCOPE);
  if (!inboxes.length) return { sections: [], note: NOT_SET_UP };
  const minutes = minutesOf(ctx.options);
  const since = new Date(now - minutes * 60_000);
  const results = await Promise.allSettled(
    inboxes.map((inbox) => {
      if (inbox.kind === "imap") return checkInbox(inbox, since, ctx.signal, reach, now, ctx.google);
      // An account removed in Settings → Accounts is not read: its tokens are gone.
      const linked = accounts.find((a) => a.email === inbox.email);
      if (!linked) return Promise.reject(new Error(`not linked any more: link it again in Settings → Accounts, or remove the inbox`));
      return checkInbox(inbox, since, ctx.signal, reach, now, ctx.google, linked);
    }),
  );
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
/** What Codes reads now, from the saved inboxes and the linked accounts. */
const reading = async (ctx: PluginLoginContext) => inboxesRead(readInboxes(ctx.dataDir), await ctx.google.accounts(), GMAIL_SCOPE);

const YES_NO = [
  { value: "yes", label: "Yes, open Google's consent page" },
  { value: "no", label: "Not now" },
];

/**
 * Adds a Gmail account (D0081, D0082): a linked Google account Codes doesn't read yet (taken out, or
 * without Gmail access), or a new one linked here (the runner's sign-in, in this same dialog). An
 * account that hasn't given Gmail access is asked for it only on the person's yes (incremental consent).
 */
async function addGmail(ctx: PluginLoginContext): Promise<string> {
  const read = await reading(ctx);
  const linked = (await ctx.google.accounts()).filter((a) => !read.some((i) => i.kind === "gmail" && i.email === a.email));
  let what = "link";
  if (linked.length) {
    const choices = [
      ...linked.map((a) => ({ value: a.email, label: `${a.email}${a.scopes.includes(GMAIL_SCOPE) ? "" : " (Google asks for Gmail access)"}` })),
      { value: "link", label: "Link another Google account" },
    ];
    what = (await ctx.input("Which Google account's Gmail?", { initial: linked[0]!.email, choices })).trim().toLowerCase() || linked[0]!.email;
  }
  let email: string;
  if (what === "link") {
    const added = await ctx.google.link({ scopes: [GMAIL_SCOPE] });
    if (!added.scopes.includes(GMAIL_SCOPE)) throw new Error(`Google didn't give Gmail access for ${added.email}`);
    email = added.email;
  } else {
    const account = linked.find((a) => a.email === what);
    if (!account) throw new Error(`${what} is not a linked Google account`);
    email = account.email;
    if (!account.scopes.includes(GMAIL_SCOPE)) {
      const ok = (await ctx.input(`${email} hasn't given Cleat access to its Gmail. Ask Google for it now?`, { initial: "yes", choices: YES_NO })).trim() || "yes";
      if (ok !== "yes") return `Nothing changed: ${email} has no Gmail access yet.`;
      const added = await ctx.google.link({ email, scopes: [GMAIL_SCOPE] });
      if (!added.scopes.includes(GMAIL_SCOPE)) throw new Error(`Google didn't give Gmail access for ${added.email}`);
      email = added.email;
    }
  }
  // Back in: its "off" entry goes; a linked account with Gmail access is read without one.
  writeInboxes(ctx.dataDir, readInboxes(ctx.dataDir).filter((i) => !(i.kind === "gmail" && i.email === email)));
  return `Codes reads ${listed(await reading(ctx))}.`;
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
  return `Codes reads ${listed(await reading(ctx))}.`;
}

/** Takes an inbox out: an IMAP one is forgotten, a linked account's Gmail is marked off (it stays linked). */
async function removeInbox(ctx: PluginLoginContext): Promise<string> {
  const read = await reading(ctx);
  if (!read.length) return "Codes reads no inbox.";
  const email = (await ctx.input("Which inbox should Codes stop reading?", { choices: read.map((i) => ({ value: `${i.kind}:${i.email}`, label: `${i.email} (${kindName(i)})` })) })).trim().toLowerCase();
  const gone = read.find((i) => `${i.kind}:${i.email}` === email || i.email === email);
  if (!gone) throw new Error(`Codes doesn't read ${email}`);
  const saved = readInboxes(ctx.dataDir).filter((i) => !(i.kind === gone.kind && i.email === gone.email));
  writeInboxes(ctx.dataDir, gone.kind === "gmail" ? [...saved, { kind: "gmail", email: gone.email, off: true }] : saved);
  const left = await reading(ctx);
  return left.length ? `Codes reads ${listed(left)}.` : "Codes reads no inbox now.";
}

/** Connect in Settings (or `cleat plugin login codes`): adds an inbox, Gmail or IMAP, or removes one. Each run adds one more. */
export async function codesLogin(ctx: PluginLoginContext, reach: Reach = REAL): Promise<string> {
  const read = await reading(ctx);
  const choices = [
    { value: "gmail", label: "Add a Gmail account" },
    { value: "imap", label: "Add an inbox over IMAP (iCloud, Fastmail, Yahoo…)" },
    ...(read.length ? [{ value: "remove", label: "Stop reading an inbox" }] : []),
  ];
  const what = (await ctx.input(read.length ? `Codes reads ${listed(read)}.` : "Codes reads no inbox yet.", { initial: "gmail", choices })).trim().toLowerCase();
  if (what === "gmail" || what === "g") return addGmail(ctx);
  if (what === "imap" || what === "i") return addImap(ctx, reach.imap);
  if (what === "remove" || what === "r") return removeInbox(ctx);
  throw new Error(`"${what}" is not gmail, imap or remove`);
}

export default definePlugin({
  title: "Codes",
  about: "Sign-in codes from your inbox, read-only, ready to copy",
  icon: "mail",
  hotkey: "CommandOrControl+Alt+O",
  // Gmail through the runner's linked Google accounts (D0081).
  google: [GMAIL_SCOPE],
  // Cheap API calls, and codes are good for minutes: worked out again every 15 s while the tab is looked at.
  refreshMs: 15_000,
  // Codes and sign-in links are never written to disk.
  keep: false,
  view: (ctx) => codesView(ctx),
  login: (ctx) => codesLogin(ctx),
  signedIn: (ctx) => inboxesRead(readInboxes(ctx.dataDir), ctx.googleAccounts, GMAIL_SCOPE).length > 0,
});

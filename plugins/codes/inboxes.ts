// The inboxes the codes plugin reads (D0076): any number of Gmail accounts (each only its address: the
// account and its sign-in are the runner's linked Google accounts, D0081) and IMAP inboxes (each its app
// password), in one file in the plugin's data folder, readable by the person only. Every linked account
// with Gmail access is read without being added (D0082); a Gmail entry with `off` is one the person
// took out.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const INBOXES_FILE = "inboxes.json";

/** A linked Google account's Gmail, by its address; `off` when the person took it out. */
export interface GmailInbox {
  kind: "gmail";
  email: string;
  off?: true;
}

export interface ImapInbox {
  kind: "imap";
  email: string;
  host: string;
  port: number;
  user: string;
  password: string;
}

export type Inbox = GmailInbox | ImapInbox;

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** An inbox as saved, or null when it is not one. */
function inboxOf(v: unknown): Inbox | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!str(o.email)) return null;
  // Only the address: an old entry's grant is the runner's to import (D0081), never the plugin's to read.
  if (o.kind === "gmail") return o.off === true ? { kind: "gmail", email: o.email.toLowerCase(), off: true } : { kind: "gmail", email: o.email.toLowerCase() };
  if (o.kind === "imap" && str(o.host) && typeof o.port === "number" && Number.isInteger(o.port) && o.port > 0 && o.port < 65536 && str(o.user) && str(o.password))
    return { kind: "imap", email: o.email, host: o.host, port: o.port, user: o.user, password: o.password };
  return null;
}

/** The saved inboxes; none when there is no file or it is not one. */
export function readInboxes(dataDir: string): Inbox[] {
  const file = join(dataDir, INBOXES_FILE);
  if (!existsSync(file)) return [];
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(v) ? v.map(inboxOf).filter((i): i is Inbox => i !== null) : [];
  } catch {
    return [];
  }
}

/** Saves the inboxes, readable by the person only. */
export function writeInboxes(dataDir: string, inboxes: Inbox[]): string {
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, INBOXES_FILE);
  // A new file, made readable by the person only before anything is in it, then put in the old one's place:
  // an old file with wider rights never holds the secrets, not even for a moment.
  const fresh = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(fresh, JSON.stringify(inboxes, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    chmodSync(fresh, 0o600);
    renameSync(fresh, file);
  } finally {
    rmSync(fresh, { force: true });
  }
  return file;
}

/**
 * The inboxes read (D0082): the IMAP ones saved, and the Gmail of every linked account that has given
 * `scope` (Gmail's) and wasn't taken out. `linked` is the runner's linked Google accounts.
 */
export function inboxesRead(saved: Inbox[], linked: { email: string; scopes: string[] }[], scope: string): Inbox[] {
  const off = new Set(saved.filter((i) => i.kind === "gmail" && i.off).map((i) => i.email));
  const gmail: Inbox[] = linked.filter((a) => a.scopes.includes(scope) && !off.has(a.email)).map((a) => ({ kind: "gmail", email: a.email }));
  return [...gmail, ...saved.filter((i) => i.kind === "imap")];
}

/** The inboxes with this one in, in the place of one of the same address and kind. */
export function withInbox(inboxes: Inbox[], inbox: Inbox): Inbox[] {
  const at = inboxes.findIndex((i) => i.email === inbox.email && i.kind === inbox.kind);
  return at < 0 ? [...inboxes, inbox] : inboxes.map((i, n) => (n === at ? inbox : i));
}

/** Known mail services' IMAP servers, by the address's domain. */
const SERVERS: [RegExp, string][] = [
  [/^(?:icloud|me|mac)\.com$/, "imap.mail.me.com"],
  [/^(?:fastmail\.(?:com|fm)|messagingengine\.com)$/, "imap.fastmail.com"],
  [/^(?:yahoo\.[a-z.]+|ymail\.com|rocketmail\.com)$/, "imap.mail.yahoo.com"],
  [/^aol\.com$/, "imap.aol.com"],
  [/^(?:gmail|googlemail)\.com$/, "imap.gmail.com"],
  [/^(?:outlook|hotmail|live|msn)\.[a-z.]+$/, "outlook.office365.com"],
  [/^zoho\.(?:com|eu)$/, "imap.zoho.com"],
  [/^gmx\.[a-z.]+$/, "imap.gmx.com"],
  [/^(?:mail|inbox)\.ru$/, "imap.mail.ru"],
];

/** The IMAP server an address's mail is likely on: a known service's, else imap.<its domain>. */
export function guessServer(email: string): string {
  const domain = email.split("@")[1]?.trim().toLowerCase() ?? "";
  return SERVERS.find(([re]) => re.test(domain))?.[1] ?? (domain ? `imap.${domain}` : "");
}

/** "host" or "host:port" as a server; the port is 993 when not given. */
export function parseServer(s: string): { host: string; port: number } | null {
  const m = s.trim().match(/^([a-z0-9.-]+)(?::(\d{1,5}))?$/i);
  if (!m) return null;
  const port = m[2] ? Number(m[2]) : 993;
  return port > 0 && port < 65536 ? { host: m[1]!.toLowerCase(), port } : null;
}

// The Google accounts the runner keeps (D0081): one entry per Google account, linked once in Settings →
// Accounts and shared by every plugin that declares Google scopes (Calendar, Codes' Gmail). This file owns
// the grants (the OAuth client each was made with and its refresh token, in <data>/google-accounts.json,
// readable by the person only), the sign-in that links one (an installed app's OAuth: PKCE and a loopback
// redirect on 127.0.0.1, with Cleat's own client or the person's, D0059, D0078), the access tokens made
// from them, removing one (revoked at Google, then forgotten), and importing the grants Calendar and Codes
// kept in their own folders before. A refresh token or a client secret never leaves this file: not over
// the API, not to a plugin, not into a log line.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PluginGoogle, PluginInputOptions, PluginLoginGoogle } from "../plugin";
import type { GoogleAccount } from "../shared/protocol";

export const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
/** Calendar's primary calendar: its id is the account's address (how an old Calendar grant learns whose it is). */
export const PRIMARY_CALENDAR_URL = "https://www.googleapis.com/calendar/v3/calendars/primary";
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
/** Asked with every link, so the account's address comes back with its tokens (the id token's `email`). */
export const IDENTITY_SCOPES = ["openid", "email"];
/** A Google API scope as a plugin declares it. */
export const SCOPE = /^https:\/\/www\.googleapis\.com\/auth\/[a-z0-9._-]+$/;
/** The store, in the runner's data folder. */
export const ACCOUNTS_FILE = "google-accounts.json";
/** How long a link waits for the person in the browser, and how long a revoke may take. */
export const LINK_WAIT_MS = 5 * 60_000;
export const REVOKE_TIMEOUT_MS = 5_000;
/** After an import that couldn't finish (offline), how long before it is tried again. */
export const IMPORT_RETRY_MS = 60_000;
/** How long before an access token's expiry it is taken as expired. */
const EARLY_MS = 60_000;

export interface Client {
  clientId: string;
  clientSecret: string;
}

/**
 * Cleat's own Google OAuth client (D0078): a Desktop app in the owner's Google Cloud project "Cleat",
 * with calendar.readonly and gmail.readonly. A Desktop client's secret is not a secret by Google's own
 * rules (it ships inside every copy of an installed app), so it is here in the open; PKCE and the
 * loopback redirect are what keep a sign-in the person's own.
 */
export const CLEAT_CLIENT: Client = {
  clientId: "483840449664-q9gombb4sjpa3u00uu2lm5omkki8qv69.apps.googleusercontent.com",
  clientSecret: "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",
};

/** Whether a client is the person's own, not Cleat's. */
export const isOwnClient = (c: Client | null | undefined): c is Client => Boolean(c && c.clientId && c.clientId !== CLEAT_CLIENT.clientId);

/** The link's choice between Cleat's client and the person's own. */
export const CLIENT_CHOICES = [
  { value: "cleat", label: "Sign in with Google (just pick your account)" },
  { value: "own", label: "Use my own Google OAuth client (advanced)" },
];

export interface Fetch {
  (input: string | URL, init?: RequestInit): Promise<Response>;
}

/** One consent's grant: the client it was made with, its refresh token, and the scopes it gave. */
export interface Grant extends Client {
  refreshToken: string;
  scopes: string[];
}

/** An account as the store keeps it. Several grants when its scopes came from different clients (an import). */
export interface StoredAccount {
  email: string;
  grants: Grant[];
  linkedAt: string;
}

/** What a link or a login's questions go through: the sign-in dialog's, or the terminal's. */
export interface LinkIo {
  signal: AbortSignal;
  openUrl(url: string): Promise<void>;
  input(question: string, options?: PluginInputOptions): Promise<string>;
  log(...parts: unknown[]): void;
  /** A plugin's options: `clientId` and `clientSecret` there are the person's own client, used without asking. */
  options?: Record<string, unknown>;
}

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");
const unique = <T>(xs: T[]) => [...new Set(xs)];

/** A scope in words: calendar.readonly is "Calendar", gmail.readonly "Gmail". */
export function scopeName(scope: string): string {
  if (scope === CALENDAR_SCOPE) return "Calendar";
  if (scope === GMAIL_SCOPE) return "Gmail";
  return scope.replace(/^https:\/\/www\.googleapis\.com\/auth\//, "");
}

function grantOf(v: unknown): Grant | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!str(o.clientId) || !str(o.clientSecret) || !str(o.refreshToken)) return null;
  const scopes = Array.isArray(o.scopes) ? o.scopes.filter((s): s is string => typeof s === "string" && SCOPE.test(s)) : [];
  return { clientId: o.clientId, clientSecret: o.clientSecret, refreshToken: o.refreshToken, scopes };
}

function accountOf(v: unknown): StoredAccount | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!str(o.email) || !Array.isArray(o.grants)) return null;
  const grants = o.grants.map(grantOf).filter((g): g is Grant => g !== null);
  if (!grants.length) return null;
  return { email: o.email.toLowerCase(), grants, linkedAt: str(o.linkedAt) ? o.linkedAt : new Date(0).toISOString() };
}

/** The stored accounts; none when there is no file or it is not one. */
export function readAccounts(dataDir: string): StoredAccount[] {
  const file = join(dataDir, ACCOUNTS_FILE);
  if (!existsSync(file)) return [];
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    const list = Array.isArray((v as { accounts?: unknown })?.accounts) ? (v as { accounts: unknown[] }).accounts : [];
    return list.map(accountOf).filter((a): a is StoredAccount => a !== null);
  } catch {
    return [];
  }
}

/**
 * Writes a file readable by the person only: a new file, made so before anything is in it, then put in
 * the old one's place, so an old file with wider rights never holds the secrets, not even for a moment.
 */
export function writePrivate(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const fresh = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(fresh, content, { mode: 0o600, flag: "wx" });
    chmodSync(fresh, 0o600);
    renameSync(fresh, file);
  } finally {
    rmSync(fresh, { force: true });
  }
}

export function writeAccounts(dataDir: string, accounts: StoredAccount[]): string {
  const file = join(dataDir, ACCOUNTS_FILE);
  writePrivate(file, JSON.stringify({ accounts }, null, 2) + "\n");
  return file;
}

/** The account as the pages and plugins see it: no token, no secret. */
export function publicOf(a: StoredAccount): GoogleAccount {
  return { email: a.email, scopes: unique(a.grants.flatMap((g) => g.scopes)).sort(), ownClient: a.grants.some(isOwnClient), linkedAt: a.linkedAt };
}

/** The accounts with this grant in: an account's grants of the same client (or the same token) are replaced by it. */
export function withGrant(accounts: StoredAccount[], email: string, grant: Grant, at = new Date().toISOString()): StoredAccount[] {
  const found = accounts.find((a) => a.email === email);
  if (!found) return [...accounts, { email, grants: [grant], linkedAt: at }];
  const grants = [...found.grants.filter((g) => g.clientId !== grant.clientId && g.refreshToken !== grant.refreshToken), grant];
  return accounts.map((a) => (a === found ? { email, grants, linkedAt: at } : a));
}

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A PKCE verifier and its S256 challenge. */
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

/**
 * Google's consent page for this client, coming back to `redirectUri`: offline (a refresh token),
 * every scope given before kept (include_granted_scopes), the account picker and the consent asked each
 * time (so a refresh token comes back again), `email` preselected when given.
 */
export function authUrl(o: { clientId: string; redirectUri: string; challenge: string; state: string; scopes: string[]; email?: string }): string {
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    response_type: "code",
    scope: o.scopes.join(" "),
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: "select_account consent",
    code_challenge: o.challenge,
    code_challenge_method: "S256",
    state: o.state,
    ...(o.email ? { login_hint: o.email } : {}),
  }).toString();
  return u.href;
}

async function tokenCall(fetcher: Fetch, body: Record<string, string>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const res = await fetcher(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString(), signal });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const why = [json.error, json.error_description].filter((x) => typeof x === "string").join(": ") || `HTTP ${res.status}`;
    throw new Error(`Google refused the token request (${why})`);
  }
  return json;
}

/** The address in an id token Google's token endpoint gave (straight from Google over TLS, so read, not verified); null without one. */
export function emailOfIdToken(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  try {
    const claims = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")) as { email?: unknown };
    return typeof claims.email === "string" && claims.email.includes("@") ? claims.email.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Waits on 127.0.0.1 for Google's redirect after the person signs in: resolves with the code, or
 * rejects with what Google said (denied) or when `signal` ends. The page says to go back to Cleat.
 */
export function loopback(state: string, signal: AbortSignal): { redirectUri: string; code: Promise<string>; stop: () => void } {
  let settle: { ok: (code: string) => void; fail: (e: Error) => void } = { ok: () => {}, fail: () => {} };
  const code = new Promise<string>((ok, fail) => (settle = { ok, fail }));
  const page = (words: string) => new Response(`<!doctype html><meta charset="utf-8"><title>Cleat</title><p style="font:16px system-ui;margin:3em">${words}</p>`, { headers: { "content-type": "text/html; charset=utf-8" } });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const u = new URL(req.url);
      if (u.pathname !== "/") return new Response("not found", { status: 404 });
      if (u.searchParams.get("state") !== state) return page("This sign-in is not the one Cleat started. Link the account again from Cleat's Settings → Accounts.");
      const error = u.searchParams.get("error");
      if (error) {
        settle.fail(new Error(`Google said: ${error}`));
        return page("Signing in was cancelled. You can close this tab.");
      }
      const got = u.searchParams.get("code");
      if (!got) return page("Google sent no code. Link the account again from Cleat's Settings → Accounts.");
      settle.ok(got);
      return page("Linked: Cleat can use this Google account now. You can close this tab.");
    },
  });
  // Gracefully: the page answering the redirect still reaches the browser.
  const stop = () => void server.stop();
  signal.addEventListener("abort", () => settle.fail(new Error("signing in was stopped")), { once: true });
  return { redirectUri: `http://127.0.0.1:${server.port}/`, code, stop };
}

/**
 * The person's own OAuth client: `clientId` and `clientSecret` from the options, else asked, offering
 * `before` (one linked with earlier) and reusing its secret when the id is the same.
 */
export async function ownClient(io: LinkIo, before: Client | null): Promise<Client> {
  const options = io.options ?? {};
  // An empty answer takes the one offered.
  const clientId =
    text(options.clientId) || (await io.input("Your Google OAuth client ID (a Desktop app client; how: docs/plugins.md)", { initial: before?.clientId ?? "" })).trim() || (before?.clientId ?? "");
  if (!clientId) throw new Error("no client ID given");
  const clientSecret = text(options.clientSecret) || (before?.clientId === clientId ? before.clientSecret : "") || (await io.input("Its client secret", { secret: true })).trim();
  if (!clientSecret) throw new Error("no client secret given");
  return { clientId, clientSecret };
}

/** Whether options name the person's own client: then it is used without asking. */
export const ownInOptions = (options: Record<string, unknown> | undefined) => text(options?.clientId) !== "";

export interface GoogleAccountsOptions {
  /** The runner's data folder: the store is in it, and the plugins' folders whose old grants are imported. */
  dataDir: string;
  /** Google's endpoints are reached through this (tests pass a fake Google). */
  fetcher?: Fetch;
  /** The scopes a link asks for besides the ones asked: what the plugins that are on declare. */
  wanted?: () => string[];
  /** Told the accounts after each change (a link, a removal, an import). */
  changed?: (accounts: GoogleAccount[]) => void;
  log?: (...parts: unknown[]) => void;
}

export class GoogleAccounts {
  private readonly fetcher: Fetch;
  /** Access tokens by refresh token, in memory only, kept until shortly before they expire. */
  private readonly tokens = new Map<string, { token: string; until: number }>();
  private importing: Promise<void> | null = null;
  private importTried = 0;
  /** No old grant is left in a plugin's folder: nothing more to import. */
  private imported = false;

  constructor(private readonly options: GoogleAccountsOptions) {
    this.fetcher = options.fetcher ?? fetch;
  }

  /** The linked accounts, as the pages see them. */
  list(): GoogleAccount[] {
    return readAccounts(this.options.dataDir).map(publicOf);
  }

  /** The scopes Link a Google account asks for now. */
  wanted(): string[] {
    return unique((this.options.wanted?.() ?? []).filter((s) => SCOPE.test(s))).sort();
  }

  private log(...parts: unknown[]): void {
    (this.options.log ?? console.log)("google accounts:", ...parts);
  }

  private changed(): void {
    this.options.changed?.(this.list());
  }

  // ---------- importing the plugins' own grants (D0081) ----------

  private get calendarGrantFile(): string {
    return join(this.options.dataDir, "plugins", "calendar", "google.json");
  }

  private get codesInboxesFile(): string {
    return join(this.options.dataDir, "plugins", "codes", "inboxes.json");
  }

  /** Whether an old grant is still in a plugin's folder. */
  private hasLegacy(): boolean {
    if (existsSync(this.calendarGrantFile)) return true;
    try {
      const v: unknown = JSON.parse(readFileSync(this.codesInboxesFile, "utf8"));
      return Array.isArray(v) && v.some((i) => (i as { kind?: unknown })?.kind === "gmail" && str((i as { refreshToken?: unknown }).refreshToken));
    } catch {
      return false;
    }
  }

  /**
   * Imports the grants Calendar (plugins/calendar/google.json) and Codes (Gmail inboxes in
   * plugins/codes/inboxes.json) kept before (D0081): each into its account by address, keeping its
   * client; Calendar's selection then names it, and Codes' inbox keeps only its address. An old file
   * goes once its grant is in the store. One that can't be read now (offline) is tried again later.
   */
  ready(now = Date.now()): Promise<void> {
    if (this.importing) return this.importing;
    if (this.imported || now - this.importTried < IMPORT_RETRY_MS) return Promise.resolve();
    if (!this.hasLegacy()) {
      this.imported = true;
      return Promise.resolve();
    }
    this.importTried = now;
    this.importing = this.importLegacy()
      .catch((e) => this.log(`importing the plugins' Google sign-ins failed (tried again later): ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => (this.importing = null));
    return this.importing;
  }

  private async importLegacy(): Promise<void> {
    let imported = 0;
    // Codes first: its inboxes know their addresses, so nothing is asked of Google.
    const codesFile = this.codesInboxesFile;
    if (existsSync(codesFile)) {
      const raw: unknown = JSON.parse(readFileSync(codesFile, "utf8"));
      if (Array.isArray(raw)) {
        let accounts = readAccounts(this.options.dataDir);
        const kept: unknown[] = [];
        for (const item of raw) {
          const o = (item ?? {}) as Record<string, unknown>;
          const grant = o.kind === "gmail" && str(o.email) ? grantOf({ ...o, scopes: [GMAIL_SCOPE] }) : null;
          if (!grant) {
            kept.push(item);
            continue;
          }
          const email = (o.email as string).toLowerCase();
          if (!accounts.some((a) => a.email === email && a.grants.some((g) => g.refreshToken === grant.refreshToken))) {
            accounts = withGrantKept(accounts, email, grant);
            imported++;
          }
          kept.push({ kind: "gmail", email });
        }
        // The store first: a failure here leaves the old file as it was.
        writeAccounts(this.options.dataDir, accounts);
        writePrivate(codesFile, JSON.stringify(kept, null, 2) + "\n");
      }
    }
    const calendarFile = this.calendarGrantFile;
    if (existsSync(calendarFile)) {
      let old: Grant | null = null;
      try {
        old = grantOf({ ...(JSON.parse(readFileSync(calendarFile, "utf8")) as object), scopes: [CALENDAR_SCOPE] });
      } catch {
        old = null;
      }
      if (!old) {
        this.log("plugins/calendar/google.json is not a grant: left out");
        rmSync(calendarFile, { force: true });
      } else {
        const known = readAccounts(this.options.dataDir).find((a) => a.grants.some((g) => g.refreshToken === old!.refreshToken))?.email;
        let email = known ?? null;
        if (!email) {
          try {
            email = await this.primaryCalendarOf(old);
          } catch (e) {
            if (!/invalid_grant/.test(e instanceof Error ? e.message : "")) throw e;
            // A revoked grant is nothing to keep: Calendar asks to connect again.
            this.log("Calendar's old Google sign-in was revoked: left out");
            rmSync(calendarFile, { force: true });
          }
        }
        if (email) {
          if (!known) {
            writeAccounts(this.options.dataDir, withGrantKept(readAccounts(this.options.dataDir), email, old));
            imported++;
          }
          const selection = join(this.options.dataDir, "plugins", "calendar", "accounts.json");
          let picked: string[] = [];
          try {
            const v = JSON.parse(readFileSync(selection, "utf8")) as { accounts?: unknown };
            picked = Array.isArray(v.accounts) ? v.accounts.filter((x): x is string => typeof x === "string") : [];
          } catch {
            picked = [];
          }
          writePrivate(selection, JSON.stringify({ accounts: unique([...picked, email]) }, null, 2) + "\n");
          rmSync(calendarFile, { force: true });
        }
      }
    }
    if (imported) {
      this.log(`imported ${imported} Google sign-in${imported === 1 ? "" : "s"} from the plugins' folders`);
      this.changed();
    }
  }

  /** An old Calendar grant's address: its primary calendar's id. */
  private async primaryCalendarOf(grant: Grant): Promise<string> {
    const token = await this.refresh(grant);
    const res = await this.fetcher(PRIMARY_CALENDAR_URL, { headers: { authorization: `Bearer ${token}` } });
    const json = (await res.json().catch(() => ({}))) as { id?: unknown };
    if (!res.ok || typeof json.id !== "string" || !json.id.includes("@")) throw new Error(`Google Calendar answered ${res.status} for the primary calendar`);
    return json.id.toLowerCase();
  }

  // ---------- tokens ----------

  /** An access token for a grant: the one kept while it is good, else a new one. */
  private async refresh(grant: Grant, signal?: AbortSignal, now = Date.now()): Promise<string> {
    const kept = this.tokens.get(grant.refreshToken);
    if (kept && kept.until > now) return kept.token;
    const json = await tokenCall(this.fetcher, { client_id: grant.clientId, client_secret: grant.clientSecret, refresh_token: grant.refreshToken, grant_type: "refresh_token" }, signal);
    if (typeof json.access_token !== "string") throw new Error("Google gave no access token");
    const seconds = typeof json.expires_in === "number" ? json.expires_in : 3600;
    this.tokens.set(grant.refreshToken, { token: json.access_token, until: now + seconds * 1000 - EARLY_MS });
    return json.access_token;
  }

  /**
   * An access token for `email` and `scope`. Throws, saying what to do, when the account isn't linked,
   * hasn't given the scope, or its sign-in has expired or was revoked.
   */
  async token(email: string, scope: string, signal?: AbortSignal, now = Date.now()): Promise<string> {
    await this.ready();
    const address = email.trim().toLowerCase();
    const account = readAccounts(this.options.dataDir).find((a) => a.email === address);
    if (!account) throw new Error(`${address} is not linked to Cleat any more: link it again in Settings → Accounts`);
    // The newest grant that gave the scope.
    const grant = [...account.grants].reverse().find((g) => g.scopes.includes(scope));
    if (!grant) throw new Error(`${address} hasn't given Cleat ${scopeName(scope)} access: link it again in Settings → Accounts, or press Choose… in the plugin's row, to add it`);
    try {
      return await this.refresh(grant, signal, now);
    } catch (e) {
      if (/invalid_grant/.test(e instanceof Error ? e.message : "")) throw new Error(`the Google sign-in of ${address} has expired or was revoked: link it again in Settings → Accounts`);
      throw e;
    }
  }

  /** Forgets kept access tokens (tests). */
  forgetTokens(): void {
    this.tokens.clear();
  }

  // ---------- linking and removing ----------

  /**
   * Links a Google account (Settings' Link a Google account, or a plugin's Connect): Cleat's client or
   * the person's own, Google's consent page for `scopes` and the wanted ones (and the address, so the
   * account is known), the code taken on 127.0.0.1 and turned into a refresh token, kept in the store.
   * `email`: the account to add scopes to, whose client is used again without asking.
   */
  async link(io: LinkIo, o: { scopes?: string[]; email?: string } = {}): Promise<GoogleAccount> {
    await this.ready();
    const asked = unique([...(o.scopes ?? []), ...this.wanted()].filter((s) => SCOPE.test(s)));
    if (!asked.length) throw new Error("no plugin that is on uses Google: turn on Calendar or Codes first");
    const accounts = readAccounts(this.options.dataDir);
    const target = o.email ? accounts.find((a) => a.email === o.email!.trim().toLowerCase()) : undefined;
    const ownBefore = accounts.flatMap((a) => a.grants).filter(isOwnClient).at(-1) ?? null;
    let client: Client;
    if (ownInOptions(io.options)) client = await ownClient(io, ownBefore);
    else if (target) {
      const last = target.grants.at(-1)!;
      client = { clientId: last.clientId, clientSecret: last.clientSecret };
    } else {
      // An empty answer takes the one offered: the own client linked with before, else Cleat's.
      const offered = ownBefore ? "own" : "cleat";
      const how = (await io.input("How should Cleat sign in to Google?", { initial: offered, choices: CLIENT_CHOICES })).trim().toLowerCase() || offered;
      client = how === "own" ? await ownClient(io, ownBefore) : CLEAT_CLIENT;
    }
    const { verifier, challenge } = await pkce();
    const state = crypto.randomUUID();
    const back = loopback(state, AbortSignal.any([io.signal, AbortSignal.timeout(LINK_WAIT_MS)]));
    try {
      await io.openUrl(authUrl({ clientId: client.clientId, redirectUri: back.redirectUri, challenge, state, scopes: [...IDENTITY_SCOPES, ...asked], ...(target ? { email: target.email } : {}) }));
      io.log("Waiting for you to sign in in the browser…");
      const code = await back.code;
      const json = await tokenCall(
        this.fetcher,
        { client_id: client.clientId, client_secret: client.clientSecret, code, code_verifier: verifier, grant_type: "authorization_code", redirect_uri: back.redirectUri },
        io.signal,
      );
      if (typeof json.refresh_token !== "string") throw new Error("Google gave no refresh token: link the account again");
      const granted = typeof json.scope === "string" ? json.scope.split(/\s+/) : asked;
      const scopes = unique(granted.filter((s) => SCOPE.test(s) && !/\/auth\/userinfo\./.test(s))).sort();
      let email = emailOfIdToken(json.id_token);
      if (!email && typeof json.access_token === "string") email = await this.userinfoEmail(json.access_token, io.signal);
      if (!email) throw new Error("Google didn't say which account signed in: link it again");
      const grant: Grant = { ...client, refreshToken: json.refresh_token, scopes };
      const before = readAccounts(this.options.dataDir);
      // The grants this one replaces: their access tokens go with them.
      for (const g of before.find((a) => a.email === email)?.grants ?? []) if (g.clientId === grant.clientId) this.tokens.delete(g.refreshToken);
      const next = withGrant(before, email, grant);
      writeAccounts(this.options.dataDir, next);
      if (typeof json.access_token === "string") {
        const seconds = typeof json.expires_in === "number" ? json.expires_in : 3600;
        this.tokens.set(grant.refreshToken, { token: json.access_token, until: Date.now() + seconds * 1000 - EARLY_MS });
      }
      if (target && target.email !== email) io.log(`Google signed in ${email}, not ${target.email}: ${email} is linked.`);
      const missing = asked.filter((s) => !scopes.includes(s));
      if (missing.length) io.log(`Google didn't give ${missing.map(scopeName).join(", ")} access: the plugins that need it ask again.`);
      this.changed();
      return publicOf(next.find((a) => a.email === email)!);
    } finally {
      back.stop();
    }
  }

  private async userinfoEmail(accessToken: string, signal?: AbortSignal): Promise<string | null> {
    try {
      const res = await this.fetcher(USERINFO_URL, { headers: { authorization: `Bearer ${accessToken}` }, signal });
      const json = (await res.json().catch(() => ({}))) as { email?: unknown };
      return res.ok && typeof json.email === "string" ? json.email.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  /**
   * Removes an account: each of its grants revoked at Google when it can be reached, then forgotten here,
   * its access tokens too. `revoked`: Google confirmed every revoke.
   */
  async remove(email: string): Promise<{ removed: boolean; revoked: boolean }> {
    const address = email.trim().toLowerCase();
    const account = readAccounts(this.options.dataDir).find((a) => a.email === address);
    if (!account) return { removed: false, revoked: false };
    const answers = await Promise.all(
      account.grants.map(async (g) => {
        try {
          const res = await this.fetcher(REVOKE_URL, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: g.refreshToken }).toString(),
            signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
          });
          // 400 invalid_token: revoked already.
          return res.ok || res.status === 400;
        } catch {
          return false;
        }
      }),
    );
    for (const g of account.grants) this.tokens.delete(g.refreshToken);
    writeAccounts(
      this.options.dataDir,
      readAccounts(this.options.dataDir).filter((a) => a.email !== address),
    );
    this.changed();
    return { removed: true, revoked: answers.every(Boolean) };
  }

  // ---------- what plugins get ----------

  /** A plugin's ctx.google: the accounts, and tokens for its declared scopes only. */
  forPlugin(declared: string[], signal?: AbortSignal): PluginGoogle {
    return {
      accounts: async () => {
        await this.ready();
        return this.list();
      },
      token: async (email, scope) => {
        if (!declared.includes(scope)) throw new Error(`${scope} is not in the plugin's google scopes`);
        return this.token(email, scope, signal);
      },
    };
  }

  /** A plugin login's ctx.google: as forPlugin, and linking through the login's own dialog or terminal. */
  forLogin(declared: string[], io: LinkIo): PluginLoginGoogle {
    return {
      ...this.forPlugin(declared, io.signal),
      link: async (o = {}) => {
        const stray = (o.scopes ?? []).find((s) => !declared.includes(s));
        if (stray) throw new Error(`${stray} is not in the plugin's google scopes`);
        return this.link(io, { scopes: o.scopes ?? declared, ...(o.email ? { email: o.email } : {}) });
      },
    };
  }
}

/** As withGrant, but an import never takes the place of a grant already there of the same client. */
function withGrantKept(accounts: StoredAccount[], email: string, grant: Grant): StoredAccount[] {
  const found = accounts.find((a) => a.email === email);
  if (!found) return [...accounts, { email, grants: [grant], linkedAt: new Date().toISOString() }];
  return accounts.map((a) => (a === found ? { ...a, grants: [...a.grants, grant] } : a));
}

// The Google Calendar API, called directly (D0059): an installed app's OAuth sign-in (a loopback
// redirect on 127.0.0.1 and PKCE), the refresh token kept in the plugin's data folder, and
// events.list with plain fetch. No Claude Code in between, so a view takes a fraction of a second.
// It signs in with Cleat's own Desktop OAuth client unless the person brings theirs (D0078).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginLoginContext } from "../../src/plugin";

export const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars";
export const SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
/** The file in the plugin's data folder: the OAuth client and the refresh token. */
export const GRANT_FILE = "google.json";
/** How long before an access token's expiry it is taken as expired. */
const EARLY_MS = 60_000;

export interface Grant {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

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

/** The sign-in's choice between Cleat's client and the person's own. */
export const CLIENT_CHOICES = [
  { value: "cleat", label: "Sign in with Google (just pick your account)" },
  { value: "own", label: "Use my own Google OAuth client (advanced)" },
];

export interface Fetch {
  (input: string | URL, init?: RequestInit): Promise<Response>;
}

const isGrant = (v: unknown): v is Grant =>
  typeof v === "object" && v !== null && ["clientId", "clientSecret", "refreshToken"].every((k) => typeof (v as Record<string, unknown>)[k] === "string" && (v as Record<string, string>)[k]!.length > 0);

/** A plugin's id as Settings names it: "codes" is "Codes". */
const title = (plugin: string) => plugin.charAt(0).toUpperCase() + plugin.slice(1);

/** The saved grant, or null when there is none (or it is not one). */
export function readGrant(dataDir: string): Grant | null {
  const file = join(dataDir, GRANT_FILE);
  if (!existsSync(file)) return null;
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isGrant(v) ? { clientId: v.clientId, clientSecret: v.clientSecret, refreshToken: v.refreshToken } : null;
  } catch {
    return null;
  }
}

/** Saves the grant, readable by the person only. */
export function writeGrant(dataDir: string, grant: Grant): string {
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, GRANT_FILE);
  writeFileSync(file, JSON.stringify(grant, null, 2) + "\n", { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");

/**
 * The person's own OAuth client: `clientId` and `clientSecret` from the plugin's options, else asked,
 * offering `before` (one they signed in with earlier) and reusing its secret when the id is the same.
 * `what` says what kind of client in the question.
 */
export async function ownClient(ctx: PluginLoginContext, before: Client | null, what: string): Promise<Client> {
  // An empty answer takes the one offered.
  const clientId =
    text(ctx.options.clientId) || (await ctx.input(`Your Google OAuth client ID (${what}; how: docs/plugins.md)`, { initial: before?.clientId ?? "" })).trim() || (before?.clientId ?? "");
  if (!clientId) throw new Error("no client ID given");
  const clientSecret =
    text(ctx.options.clientSecret) || (before?.clientId === clientId ? before.clientSecret : "") || (await ctx.input("Its client secret", { secret: true })).trim();
  if (!clientSecret) throw new Error("no client secret given");
  return { clientId, clientSecret };
}

/** Whether the plugin's options name the person's own client: then it is used without asking. */
export const ownInOptions = (options: Record<string, unknown>) => text(options.clientId) !== "";

/** A PKCE verifier and its S256 challenge. */
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

/** Google's consent page for this client, coming back to `redirectUri`. */
export function authUrl(clientId: string, redirectUri: string, challenge: string, state: string, scope = SCOPE, prompt = "consent"): string {
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope,
    access_type: "offline",
    // Asked every time, so Google gives a refresh token again on a second sign-in.
    prompt,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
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

/** The sign-in's code for a refresh token. */
export async function exchangeCode(
  fetcher: Fetch,
  o: { clientId: string; clientSecret: string; code: string; verifier: string; redirectUri: string },
): Promise<string> {
  const json = await tokenCall(fetcher, {
    client_id: o.clientId,
    client_secret: o.clientSecret,
    code: o.code,
    code_verifier: o.verifier,
    grant_type: "authorization_code",
    redirect_uri: o.redirectUri,
  });
  if (typeof json.refresh_token !== "string") throw new Error("Google gave no refresh token: sign in again");
  return json.refresh_token;
}

/** Access tokens by refresh token, kept until shortly before they expire. */
const tokens = new Map<string, { token: string; until: number }>();

/** An access token for the grant: the one kept while it is good, else a new one. */
export async function accessToken(fetcher: Fetch, grant: Grant, signal?: AbortSignal, now = Date.now(), plugin = "calendar"): Promise<string> {
  const kept = tokens.get(grant.refreshToken);
  if (kept && kept.until > now) return kept.token;
  let json: Record<string, unknown>;
  try {
    json = await tokenCall(fetcher, { client_id: grant.clientId, client_secret: grant.clientSecret, refresh_token: grant.refreshToken, grant_type: "refresh_token" }, signal);
  } catch (e) {
    if (/invalid_grant/.test((e as Error).message)) throw new Error(`the Google sign-in has expired or was revoked: press Reconnect beside ${title(plugin)} in Settings → Plugins`);
    throw e;
  }
  if (typeof json.access_token !== "string") throw new Error("Google gave no access token");
  const seconds = typeof json.expires_in === "number" ? json.expires_in : 3600;
  tokens.set(grant.refreshToken, { token: json.access_token, until: now + seconds * 1000 - EARLY_MS });
  return json.access_token;
}

/** Forgets kept access tokens (tests). */
export function forgetTokens(): void {
  tokens.clear();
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

/**
 * Waits on 127.0.0.1 for Google's redirect after the person signs in: resolves with the code, or
 * rejects with what Google said (denied) or when `signal` ends. The page says to go back to Cleat.
 * `plugin` is whose sign-in it is (its id), `done` what the page says once signed in.
 */
export function loopback(
  state: string,
  signal: AbortSignal,
  plugin = "calendar",
  done = "Signed in: Cleat's Calendar can read your calendar now.",
): { redirectUri: string; code: Promise<string>; stop: () => void } {
  let settle: { ok: (code: string) => void; fail: (e: Error) => void } = { ok: () => {}, fail: () => {} };
  const code = new Promise<string>((ok, fail) => (settle = { ok, fail }));
  const page = (text: string) => new Response(`<!doctype html><meta charset="utf-8"><title>Cleat</title><p style="font:16px system-ui;margin:3em">${text}</p>`, { headers: { "content-type": "text/html; charset=utf-8" } });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const u = new URL(req.url);
      if (u.pathname !== "/") return new Response("not found", { status: 404 });
      if (u.searchParams.get("state") !== state) return page(`This sign-in is not the one Cleat started. Connect ${title(plugin)} again from Cleat's Settings.`);
      const error = u.searchParams.get("error");
      if (error) {
        settle.fail(new Error(`Google said: ${error}`));
        return page("Signing in was cancelled. You can close this tab.");
      }
      const got = u.searchParams.get("code");
      if (!got) return page(`Google sent no code. Connect ${title(plugin)} again from Cleat's Settings.`);
      settle.ok(got);
      return page(`${done} You can close this tab.`);
    },
  });
  // Gracefully: the page answering the redirect still reaches the browser.
  const stop = () => void server.stop();
  signal.addEventListener("abort", () => settle.fail(new Error("signing in was stopped")), { once: true });
  return { redirectUri: `http://127.0.0.1:${server.port}/`, code, stop };
}

// A fake Google for the tests (D0081): the token endpoint (a code for a refresh token, an id token and
// the scopes given; a refresh token for an access token), the revoke endpoint, the primary calendar's
// id, events.list and Gmail's messages. No test talks to Google. Also the person signing in, and an io for a link.
import type { GoogleAccount, PluginGoogle, PluginLoginContext, PluginLoginGoogle } from "../../src/plugin";
import { CALENDAR_SCOPE, GMAIL_SCOPE, GoogleAccounts, type LinkIo, PRIMARY_CALENDAR_URL, REVOKE_URL, TOKEN_URL } from "../../src/runner/google-accounts";

export { CALENDAR_SCOPE, GMAIL_SCOPE };

export interface Call {
  url: URL;
  init?: RequestInit;
}

/** An id token as Google's token endpoint gives one: only its claims are read. */
export const idToken = (email: string) => `x.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString("base64url")}.y`;

export function fakeGoogle(
  o: {
    /** Who signs in. */
    email?: string;
    /** The scopes the consent gives (besides the identity ones); default: the ones asked. */
    give?: string[];
    /** Each calendar's answer to events.list. */
    calendars?: Record<string, { items?: unknown[]; timeZone?: string }>;
    /** The token endpoint refuses refreshing with this error (invalid_grant: revoked). */
    refreshError?: string;
    /** The revoke endpoint's status, or "down" when it can't be reached. */
    revoke?: number | "down";
    /** Every inbox's messages (raw mail text, `at` in ms). */
    gmail?: { id: string; at: number; raw: string }[];
  } = {},
) {
  const calls: Call[] = [];
  let made = 0;
  /** The scopes the last consent page asked for, read from the auth URL the person was sent to. */
  let asked: string[] = [];
  const state = { email: o.email ?? "me@example.com", give: o.give, refreshError: o.refreshError, revoke: o.revoke ?? 200 };
  const fetcher = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.href === TOKEN_URL) {
      const body = new URLSearchParams(String(init?.body));
      if (body.get("grant_type") === "authorization_code") {
        made++;
        const given = state.give ?? asked.filter((s) => s.startsWith("https://"));
        return Response.json({
          access_token: `access-${made}`,
          refresh_token: `refresh-${made}`,
          expires_in: 3599,
          scope: ["openid", "https://www.googleapis.com/auth/userinfo.email", ...given].join(" "),
          id_token: idToken(state.email),
        });
      }
      if (state.refreshError) return Response.json({ error: state.refreshError }, { status: 400 });
      return Response.json({ access_token: "access-1", expires_in: 3599 });
    }
    if (url.href === REVOKE_URL) {
      if (state.revoke === "down") throw new TypeError("fetch failed");
      return new Response("", { status: state.revoke });
    }
    if (url.href === PRIMARY_CALENDAR_URL) return Response.json({ id: state.email });
    if (url.hostname === "gmail.googleapis.com") {
      if (!/^Bearer access-\d+$/.test(new Headers(init?.headers).get("authorization") ?? "")) return Response.json({ error: { message: "no auth" } }, { status: 401 });
      const one = url.pathname.match(/\/messages\/([\w-]+)$/);
      const m = one && o.gmail?.find((x) => x.id === one[1]);
      if (m) return Response.json({ id: m.id, internalDate: String(m.at), raw: Buffer.from(m.raw).toString("base64url") });
      if (url.pathname.endsWith("/messages")) return Response.json({ messages: (o.gmail ?? []).map((x) => ({ id: x.id })) });
    }
    const m = url.pathname.match(/\/calendar\/v3\/calendars\/([^/]+)\/events$/);
    if (m) {
      if (!/^Bearer access-\d+$/.test(new Headers(init?.headers).get("authorization") ?? "")) return Response.json({ error: { message: "no auth" } }, { status: 401 });
      return Response.json(o.calendars?.[decodeURIComponent(m[1]!)] ?? { items: [] });
    }
    return Response.json({ error: { message: "not found" } }, { status: 404 });
  };
  return {
    fetcher,
    calls,
    state,
    /** What was posted to the token endpoint, each as its form. */
    tokenPosts: () => calls.filter((c) => c.url.href === TOKEN_URL).map((c) => new URLSearchParams(String(c.init?.body))),
    revokes: () => calls.filter((c) => c.url.href === REVOKE_URL).map((c) => new URLSearchParams(String(c.init?.body)).get("token")),
    /** The person signs in on the consent page at `url`: Google sends the browser back with a code. */
    async signIn(url: string, how: { error?: string } = {}) {
      const u = new URL(url);
      asked = (u.searchParams.get("scope") ?? "").split(" ");
      const back = `${u.searchParams.get("redirect_uri")}?state=${u.searchParams.get("state")}&${how.error ? `error=${how.error}` : "code=code-1"}`;
      void fetch(back).catch(() => {});
    },
  };
}

export type FakeGoogle = ReturnType<typeof fakeGoogle>;

/** An io for a link: answers from `answers` in turn ("" when they run out), the person signing in when a page opens. */
export function linkIo(g: FakeGoogle, answers: string[] = [], options: Record<string, unknown> = {}) {
  const asked: { q: string; initial?: string; choices?: string[]; secret?: boolean }[] = [];
  const opened: string[] = [];
  const io: LinkIo = {
    signal: new AbortController().signal,
    options,
    openUrl: async (url) => {
      opened.push(url);
      await g.signIn(url);
    },
    input: async (q, opts) => {
      asked.push({ q, ...(opts?.initial !== undefined ? { initial: opts.initial } : {}), ...(opts?.choices ? { choices: opts.choices.map((c) => c.value) } : {}), ...(opts?.secret ? { secret: true } : {}) });
      return answers.shift() ?? "";
    },
    log: () => {},
  };
  return { io, asked, opened };
}

/** A plugin login's context over a real store and a fake Google, as the runner gives it. */
export function loginContext(accounts: GoogleAccounts, g: FakeGoogle, o: { id: string; dataDir: string; scopes: string[]; answers?: string[]; options?: Record<string, unknown> }) {
  const l = linkIo(g, o.answers ?? [], o.options ?? {});
  const google: PluginLoginGoogle = accounts.forLogin(o.scopes, l.io);
  const ctx: PluginLoginContext = { id: o.id, options: o.options ?? {}, dataDir: o.dataDir, signal: l.io.signal, openUrl: l.io.openUrl, input: l.io.input, log: l.io.log, google };
  return { ctx, asked: l.asked, opened: l.opened };
}

/** A ctx.google that has these accounts, each token "access-1"; the tokens asked are recorded. */
export function staticGoogle(accounts: GoogleAccount[], fail: Record<string, string> = {}): PluginGoogle & { asked: [string, string][] } {
  const asked: [string, string][] = [];
  return {
    asked,
    accounts: async () => accounts,
    token: async (email, scope) => {
      asked.push([email, scope]);
      if (fail[email]) throw new Error(fail[email]);
      return "access-1";
    },
  };
}

export const account = (email: string, scopes: string[] = [CALENDAR_SCOPE, GMAIL_SCOPE]): GoogleAccount => ({ email, scopes, ownClient: false, linkedAt: "2026-12-16T00:00:00.000Z" });

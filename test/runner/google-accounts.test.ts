// The runner's Google accounts (D0081): the store, linking one through a single consent for Calendar and
// Gmail, tokens for plugins, removing one (revoked, then forgotten), and importing the grants Calendar and
// Codes kept in their own folders, all against a fake Google. And the same through the runner's routes.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOT_SIGNED_IN } from "../../plugins/calendar/plugin";
import type { GoogleAccountsResponse, GoogleRemoveResponse, LoginResponse, LoginState, PluginInfo, PluginViewResponse } from "../../src/shared/protocol";
import { loadConfig } from "../../src/runner/config";
import {
  ACCOUNTS_FILE,
  CALENDAR_SCOPE,
  CLEAT_CLIENT,
  GMAIL_SCOPE,
  GoogleAccounts,
  IMPORT_RETRY_MS,
  readAccounts,
  withGrant,
  writeAccounts,
} from "../../src/runner/google-accounts";
import { startServer, type Runner } from "../../src/runner/server";
import { fakeGoogle, type FakeGoogle, linkIo } from "./google-fake";
import { connect } from "./helpers";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const folder = () => {
  const d = mkdtempSync(join(tmpdir(), "cleat-google-"));
  dirs.push(d);
  return d;
};

const ME = "me@example.com";
const BOTH = [CALENDAR_SCOPE, GMAIL_SCOPE].sort();
const store = (g: FakeGoogle, data = folder(), wanted = BOTH) => ({ data, accounts: new GoogleAccounts({ dataDir: data, fetcher: g.fetcher, wanted: () => wanted, log: () => {} }) });

describe("the store", () => {
  test("one entry per account, readable by the person only; what is shown has no token and no secret", () => {
    const data = folder();
    const file = writeAccounts(data, withGrant([], ME, { ...CLEAT_CLIENT, refreshToken: "r-1", scopes: [CALENDAR_SCOPE] }));
    expect(file).toBe(join(data, ACCOUNTS_FILE));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const accounts = new GoogleAccounts({ dataDir: data, log: () => {} });
    expect(accounts.list()).toEqual([{ email: ME, scopes: [CALENDAR_SCOPE], ownClient: false, linkedAt: expect.any(String) }]);
    expect(JSON.stringify(accounts.list())).not.toMatch(/r-1|GOCSPX/);
    // A grant of another client is kept beside; one of the same client replaces the old one.
    const two = withGrant(readAccounts(data), ME, { clientId: "own", clientSecret: "s", refreshToken: "r-2", scopes: [GMAIL_SCOPE] });
    expect(two[0]!.grants.map((g) => g.refreshToken)).toEqual(["r-1", "r-2"]);
    expect(withGrant(two, ME, { ...CLEAT_CLIENT, refreshToken: "r-3", scopes: BOTH })[0]!.grants.map((g) => g.refreshToken)).toEqual(["r-2", "r-3"]);
    writeFileSync(file, "not json");
    expect(readAccounts(data)).toEqual([]);
  });
});

describe("linking", () => {
  test("Cleat's client by default: one consent for Calendar and Gmail, offline, PKCE, the scopes given before kept; the address from the id token", async () => {
    const g = fakeGoogle({ email: "Me@Example.com" });
    const s = store(g);
    const l = linkIo(g);
    const linked = await s.accounts.link(l.io);
    expect(l.asked).toEqual([{ q: "How should Cleat sign in to Google?", initial: "cleat", choices: ["cleat", "own"] }]);
    const u = new URL(l.opened[0]!);
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: CLEAT_CLIENT.clientId,
      response_type: "code",
      access_type: "offline",
      include_granted_scopes: "true",
      prompt: "select_account consent",
      code_challenge_method: "S256",
    });
    expect(u.searchParams.get("scope")!.split(" ")).toEqual(["openid", "email", ...BOTH]);
    expect(new URL(u.searchParams.get("redirect_uri")!).hostname).toBe("127.0.0.1");
    const exchange = g.tokenPosts()[0]!;
    expect([exchange.get("grant_type"), exchange.get("client_secret"), exchange.get("code")]).toEqual(["authorization_code", CLEAT_CLIENT.clientSecret, "code-1"]);
    expect(exchange.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(linked).toEqual({ email: ME, scopes: BOTH, ownClient: false, linkedAt: expect.any(String) });
    expect(readAccounts(s.data)).toEqual([{ email: ME, linkedAt: expect.any(String), grants: [{ ...CLEAT_CLIENT, refreshToken: "refresh-1", scopes: BOTH }] }]);
    // The token from the link is used at once: no refresh.
    expect(await s.accounts.token(ME, GMAIL_SCOPE)).toBe("access-1");
    expect(g.tokenPosts()).toHaveLength(1);
  });

  test("the person's own client, asked as the advanced way and offered again with its secret; Google leaving a scope out is said", async () => {
    const g = fakeGoogle({ give: [CALENDAR_SCOPE] });
    const s = store(g);
    const said: string[] = [];
    const first = linkIo(g, ["own", "client-9", "secret-9"]);
    first.io.log = (...p) => said.push(p.join(" "));
    const a = await s.accounts.link(first.io);
    expect(first.asked.map((q) => q.q)).toEqual(["How should Cleat sign in to Google?", "Your Google OAuth client ID (a Desktop app client; how: docs/plugins.md)", "Its client secret"]);
    expect(a).toMatchObject({ scopes: [CALENDAR_SCOPE], ownClient: true });
    expect(said.some((l) => l.includes("Google didn't give Gmail access"))).toBe(true);
    // Linking another: the own client is offered, an empty answer takes it, and its secret is not asked.
    g.state.email = "two@example.com";
    const again = linkIo(g, ["", ""]);
    await s.accounts.link(again.io);
    expect(again.asked).toEqual([
      { q: "How should Cleat sign in to Google?", initial: "own", choices: ["cleat", "own"] },
      { q: "Your Google OAuth client ID (a Desktop app client; how: docs/plugins.md)", initial: "client-9" },
    ]);
    expect(g.tokenPosts()[1]!.get("client_secret")).toBe("secret-9");
  });

  test("Google's denial is an error, and nothing is kept", async () => {
    const g = fakeGoogle();
    const s = store(g);
    const l = linkIo(g, ["cleat"]);
    l.io.openUrl = async (url) => g.signIn(url, { error: "access_denied" });
    expect(s.accounts.link(l.io)).rejects.toThrow("access_denied");
    await s.accounts.link(l.io).catch(() => {});
    expect(readAccounts(s.data)).toEqual([]);
  });
});

describe("tokens", () => {
  test("refreshed with the grant's own client, kept until they nearly expire; the newest grant with the scope is used", async () => {
    const g = fakeGoogle();
    const s = store(g);
    writeAccounts(s.data, withGrant(withGrant([], ME, { clientId: "own", clientSecret: "own-s", refreshToken: "r-cal", scopes: [CALENDAR_SCOPE] }), ME, { ...CLEAT_CLIENT, refreshToken: "r-gm", scopes: [GMAIL_SCOPE] }));
    expect(await s.accounts.token(ME, CALENDAR_SCOPE)).toBe("access-1");
    expect(await s.accounts.token(ME, CALENDAR_SCOPE)).toBe("access-1");
    expect(Object.fromEntries(g.tokenPosts()[0]!)).toEqual({ client_id: "own", client_secret: "own-s", refresh_token: "r-cal", grant_type: "refresh_token" });
    expect(g.tokenPosts()).toHaveLength(1);
    await s.accounts.token(ME, GMAIL_SCOPE);
    expect(g.tokenPosts()[1]!.get("refresh_token")).toBe("r-gm");
    // An hour on, it is asked for again.
    await s.accounts.token(ME, CALENDAR_SCOPE, undefined, Date.now() + 3600_000);
    expect(g.tokenPosts()).toHaveLength(3);
  });

  test("each failure says what to do: not linked, the scope not given, revoked", async () => {
    const g = fakeGoogle({ refreshError: "invalid_grant" });
    const s = store(g);
    writeAccounts(s.data, withGrant([], ME, { ...CLEAT_CLIENT, refreshToken: "r", scopes: [CALENDAR_SCOPE] }));
    expect(s.accounts.token("nobody@example.com", CALENDAR_SCOPE)).rejects.toThrow("nobody@example.com is not linked to Cleat any more: link it again in Settings → Accounts");
    expect(s.accounts.token(ME, GMAIL_SCOPE)).rejects.toThrow(`${ME} hasn't given Cleat Gmail access: link it again in Settings → Accounts, or press Choose… in the plugin's row, to add it`);
    expect(s.accounts.token(ME, CALENDAR_SCOPE)).rejects.toThrow(`the Google sign-in of ${ME} has expired or was revoked: link it again in Settings → Accounts`);
  });
});

describe("removing", () => {
  test("each grant revoked at Google, then forgotten with its access tokens", async () => {
    const g = fakeGoogle();
    const s = store(g);
    writeAccounts(s.data, withGrant(withGrant([], ME, { clientId: "own", clientSecret: "s", refreshToken: "r-1", scopes: [CALENDAR_SCOPE] }), ME, { ...CLEAT_CLIENT, refreshToken: "r-2", scopes: [GMAIL_SCOPE] }));
    await s.accounts.token(ME, CALENDAR_SCOPE);
    expect(await s.accounts.remove(ME)).toEqual({ removed: true, revoked: true });
    expect(g.revokes()).toEqual(["r-1", "r-2"]);
    expect(readAccounts(s.data)).toEqual([]);
    expect(readFileSync(join(s.data, ACCOUNTS_FILE), "utf8")).not.toMatch(/r-1|r-2/);
    expect(s.accounts.token(ME, CALENDAR_SCOPE)).rejects.toThrow("is not linked to Cleat any more");
    expect(await s.accounts.remove(ME)).toEqual({ removed: false, revoked: false });
  });

  test("Google out of reach: forgotten all the same, and it says Google wasn't told", async () => {
    const g = fakeGoogle({ revoke: "down" });
    const s = store(g);
    writeAccounts(s.data, withGrant([], ME, { ...CLEAT_CLIENT, refreshToken: "r", scopes: [GMAIL_SCOPE] }));
    expect(await s.accounts.remove(ME)).toEqual({ removed: true, revoked: false });
    expect(readAccounts(s.data)).toEqual([]);
  });
});

/** The old files: Calendar's grant (an own client) and Codes' inboxes, two Gmail ones and an IMAP one (on a closed local port: no test leaves the machine). */
function legacy(data: string): void {
  mkdirSync(join(data, "plugins", "calendar"), { recursive: true });
  mkdirSync(join(data, "plugins", "codes"), { recursive: true });
  writeFileSync(join(data, "plugins", "calendar", "google.json"), JSON.stringify({ clientId: "own-1", clientSecret: "own-secret", refreshToken: "cal-r" }), { mode: 0o600 });
  writeFileSync(
    join(data, "plugins", "codes", "inboxes.json"),
    JSON.stringify([
      { kind: "gmail", email: ME, ...CLEAT_CLIENT, refreshToken: "gm-r" },
      { kind: "gmail", email: "other@example.com", ...CLEAT_CLIENT, refreshToken: "gm-o" },
      { kind: "imap", email: "me@icloud.example", host: "127.0.0.1", port: 1, user: "me", password: "app-pass" },
    ]),
    { mode: 0o600 },
  );
}

describe("importing the plugins' own grants", () => {
  test("merged by address, each keeping its client; Calendar picks it, Codes keeps addresses only; the old grants go", async () => {
    const g = fakeGoogle({ email: ME });
    const s = store(g);
    legacy(s.data);
    await s.accounts.ready();
    expect(readAccounts(s.data)).toEqual([
      { email: ME, linkedAt: expect.any(String), grants: [{ ...CLEAT_CLIENT, refreshToken: "gm-r", scopes: [GMAIL_SCOPE] }, { clientId: "own-1", clientSecret: "own-secret", refreshToken: "cal-r", scopes: [CALENDAR_SCOPE] }] },
      { email: "other@example.com", linkedAt: expect.any(String), grants: [{ ...CLEAT_CLIENT, refreshToken: "gm-o", scopes: [GMAIL_SCOPE] }] },
    ]);
    expect(existsSync(join(s.data, "plugins", "calendar", "google.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(s.data, "plugins", "calendar", "accounts.json"), "utf8"))).toEqual({ accounts: [ME] });
    const inboxes = readFileSync(join(s.data, "plugins", "codes", "inboxes.json"), "utf8");
    expect(JSON.parse(inboxes)).toEqual([
      { kind: "gmail", email: ME },
      { kind: "gmail", email: "other@example.com" },
      { kind: "imap", email: "me@icloud.example", host: "127.0.0.1", port: 1, user: "me", password: "app-pass" },
    ]);
    expect(statSync(join(s.data, "plugins", "codes", "inboxes.json")).mode & 0o777).toBe(0o600);
    // Calendar's grant had no address: its primary calendar named it.
    expect(g.calls.some((c) => c.url.pathname === "/calendar/v3/calendars/primary")).toBe(true);
    // Once only.
    const before = g.calls.length;
    await s.accounts.ready(Date.now() + IMPORT_RETRY_MS * 2);
    expect(g.calls.length).toBe(before);
  });

  test("offline: Calendar's grant waits for a later try, and is not lost", async () => {
    const g = fakeGoogle({ email: ME });
    const s = store(g);
    legacy(s.data);
    const offline = new GoogleAccounts({
      dataDir: s.data,
      log: () => {},
      fetcher: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await offline.ready();
    expect(existsSync(join(s.data, "plugins", "calendar", "google.json"))).toBe(true);
    // Codes' inboxes, which need no network, are in.
    expect(readAccounts(s.data).map((a) => a.email)).toEqual([ME, "other@example.com"]);
    await s.accounts.ready();
    expect(existsSync(join(s.data, "plugins", "calendar", "google.json"))).toBe(false);
    expect(readAccounts(s.data)[0]!.grants.map((x) => x.refreshToken)).toEqual(["gm-r", "cal-r"]);
  });

  test("a revoked Calendar grant is left out, not kept", async () => {
    const g = fakeGoogle({ email: ME, refreshError: "invalid_grant" });
    const s = store(g);
    mkdirSync(join(s.data, "plugins", "calendar"), { recursive: true });
    writeFileSync(join(s.data, "plugins", "calendar", "google.json"), JSON.stringify({ clientId: "c", clientSecret: "s", refreshToken: "dead" }));
    await s.accounts.ready();
    expect(existsSync(join(s.data, "plugins", "calendar", "google.json"))).toBe(false);
    expect(readAccounts(s.data)).toEqual([]);
  });
});

// ---------- through the runner ----------

/** Google's APIs that the plugins call with fetch itself (events.list, Gmail) answered by the fake; everything else as it is. */
const realFetch = globalThis.fetch;
function plugGoogle(g: FakeGoogle): void {
  globalThis.fetch = Object.assign(
    (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return url.hostname.endsWith("googleapis.com") ? g.fetcher(url, init) : realFetch(input, init);
    },
    { preconnect: realFetch.preconnect },
  ) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
});

const runners: Runner[] = [];
afterAll(async () => {
  for (const r of runners) await r.stop();
});

/** A runner over `dir` with the fake Google, Calendar and Codes on when `on`. */
function runner(g: FakeGoogle, o: { dir?: string; on?: boolean } = {}) {
  const dir = o.dir ?? folder();
  const env = { CLEAT_CONFIG: join(dir, "config.json"), CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0", CLEAT_FAKE_AGENT: "1" };
  writeFileSync(env.CLEAT_CONFIG, JSON.stringify({ workspaces: [], ...(o.on ? { plugins: { calendar: { enabled: true }, codes: { enabled: true } } } : {}) }));
  const r = startServer(loadConfig(env), undefined, undefined, undefined, undefined, undefined, {}, {}, dir, { fetcher: g.fetcher });
  runners.push(r);
  const get = (path: string) => realFetch(r.url + path);
  const post = (path: string, body: unknown) => realFetch(r.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const view = async (id: string): Promise<PluginViewResponse> => {
    await get(`/api/plugins/${id}/view?fresh=1`);
    await r.plugins.settled(id);
    return (await (await get(`/api/plugins/${id}/view`)).json()) as PluginViewResponse;
  };
  return { r, dir, data: env.CLEAT_DATA_DIR, get, post, view };
}

async function until<T>(check: () => Promise<T | null | undefined | false>, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

describe("Settings → Accounts → Google, through the runner", () => {
  test("Link a Google account: a sign-in like any other, one consent for Calendar and Gmail; the list never carries a token", async () => {
    const g = fakeGoogle({ email: ME });
    const t = runner(g);
    await t.r.pluginsLoaded;
    const ws = await connect(t.r);
    // No plugin on: a link asks for every built-in plugin's scope.
    expect((await (await t.get("/api/accounts/google")).json()) as GoogleAccountsResponse).toEqual({ accounts: [], scopes: BOTH });
    const start = await t.post("/api/logins", { google: true });
    expect(start.status).toBe(201);
    const { login } = (await start.json()) as LoginResponse;
    expect(login).toMatchObject({ target: { google: true }, title: "Google account", status: "running" });
    const read = async () => ((await (await t.get(`/api/logins/${login.id}`)).json()) as LoginResponse).login;
    const asked = await until(async () => (await read()).question);
    expect(asked.choices.map((c) => c.value)).toEqual(["cleat", "own"]);
    await t.post(`/api/logins/${login.id}/answer`, { question: asked.id, value: "cleat" });
    const url = await until(async () => (await read()).url);
    expect(new URL(url).searchParams.get("scope")!.split(" ")).toEqual(["openid", "email", ...BOTH]);
    await g.signIn(url);
    const done: LoginState = await until(async () => {
      const l = await read();
      return l.status !== "running" && l;
    });
    expect(done).toMatchObject({ status: "done", result: `Linked ${ME}: Calendar, Gmail.` });
    const listed = await t.get("/api/accounts/google");
    const text = await listed.text();
    expect(JSON.parse(text).accounts).toEqual([{ email: ME, scopes: BOTH, ownClient: false, linkedAt: expect.any(String) }]);
    expect(text).not.toMatch(/refresh|GOCSPX|secret/);
    await ws.waitFor((m) => m.type === "google_accounts" && m.accounts.some((a) => a.email === ME));
    expect(JSON.stringify(ws.messages)).not.toMatch(/refresh-1|GOCSPX/);
    ws.close();
    // With only Calendar on, a link asks for Calendar's scope.
    await realFetch(`${t.r.url}/api/plugins/calendar`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true }) });
    expect(((await (await t.get("/api/accounts/google")).json()) as GoogleAccountsResponse).scopes).toEqual([CALENDAR_SCOPE]);
  });

  test("the routes go through the port's guard; a body that isn't one, or an unknown account, is refused", async () => {
    const t = runner(fakeGoogle());
    expect((await realFetch(`${t.r.url}/api/accounts/google/remove`, { method: "POST", body: JSON.stringify({ email: ME }) })).status).toBe(403);
    expect((await realFetch(`${t.r.url}/api/accounts/google`, { headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await t.post("/api/accounts/google/remove", { email: 5 })).status).toBe(400);
    expect((await t.post("/api/accounts/google/remove", { email: ME })).status).toBe(404);
    expect((await t.post("/api/logins", { google: true, plugin: "calendar" })).status).toBe(400);
    expect((await t.post("/api/logins", { google: "yes" })).status).toBe(400);
  });

  test("an existing person's Calendar and Gmail keep working after the import, without reconnecting; Remove stops both and forgets the tokens", async () => {
    const at = Date.now() - 60_000;
    const g = fakeGoogle({
      email: ME,
      calendars: { primary: { items: [{ id: "e1", summary: "Standup", start: { dateTime: new Date().toISOString() }, end: { dateTime: new Date(Date.now() + 15 * 60_000).toISOString() } }] } },
      gmail: [{ id: "m1", at, raw: "From: Shop <no-reply@shop.example>\r\nSubject: Your Shop code\r\nContent-Type: text/plain\r\n\r\nYour code is 445566" }],
    });
    plugGoogle(g);
    const dir = folder();
    legacy(join(dir, "data"));
    const t = runner(g, { dir, on: true });
    await t.r.pluginsLoaded;
    const accounts = ((await (await t.get("/api/accounts/google")).json()) as GoogleAccountsResponse).accounts;
    expect(accounts.map((a) => [a.email, a.scopes, a.ownClient])).toEqual([
      [ME, BOTH, true],
      ["other@example.com", [GMAIL_SCOPE], false],
    ]);
    const plugins = ((await (await t.get("/api/plugins")).json()) as { plugins: PluginInfo[] }).plugins;
    expect(plugins.map((p) => [p.id, p.signedIn])).toEqual([
      ["calendar", true],
      ["codes", true],
    ]);
    // Calendar: today's event, its token refreshed with the old grant's own client.
    const calendar = await t.view("calendar");
    expect(calendar.error).toBeNull();
    expect(calendar.view!.timeline!.events.map((e) => e.title)).toContain("Standup");
    expect(g.tokenPosts().some((p) => p.get("refresh_token") === "cal-r" && p.get("client_id") === "own-1")).toBe(true);
    // Codes: the code from Gmail, through the imported Gmail grant.
    const codes = await t.view("codes");
    expect(codes.error).toBeNull();
    expect(codes.view!.sections[0]!.rows.map((r) => r.copy)).toContain("445566");
    expect(g.tokenPosts().some((p) => p.get("refresh_token") === "gm-r")).toBe(true);
    // Remove: revoked at Google, forgotten here; Calendar and Codes stop using it.
    const removed = await t.post("/api/accounts/google/remove", { email: ME });
    const answer = (await removed.json()) as GoogleRemoveResponse;
    expect(answer).toEqual({ accounts: [expect.objectContaining({ email: "other@example.com" })], revoked: true });
    expect(g.revokes().sort()).toEqual(["cal-r", "gm-r"]);
    expect(readFileSync(join(t.data, ACCOUNTS_FILE), "utf8")).not.toMatch(/cal-r|gm-r/);
    const tokensBefore = g.tokenPosts().length;
    expect((await t.view("calendar")).view).toEqual({ sections: [], note: NOT_SIGNED_IN });
    const after = await t.view("codes");
    // Codes reads only what is linked still (D0082): the other account's Gmail and the IMAP inbox, never the removed one.
    expect(after.error).toBeNull();
    expect(JSON.stringify(after.view)).not.toContain(ME);
    expect(after.view!.sections.at(-1)!.rows.map((r) => r.title)).toEqual(["me@icloud.example"]);
    // Nothing of the removed account was refreshed again (the other inbox's token is still kept).
    expect(g.tokenPosts().slice(tokensBefore).every((p) => !["cal-r", "gm-r"].includes(p.get("refresh_token")!))).toBe(true);
    const listed = ((await (await t.get("/api/plugins")).json()) as { plugins: PluginInfo[] }).plugins;
    expect(listed.find((p) => p.id === "calendar")!.signedIn).toBe(false);
  });
});

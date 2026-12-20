// The runner's Google accounts (D0081): the store, linking one through a single consent for Calendar and
// Gmail, tokens for plugins, removing one (revoked, then forgotten), and importing the grants Calendar and
// Codes kept in their own folders, all against a fake Google. And the same through the runner's routes.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GoogleAccountsResponse, GoogleRemoveResponse, LoginResponse, LoginState, PluginViewResponse } from "../../src/shared/protocol";
import { loadConfig } from "../../src/runner/config";
import {
  ACCOUNTS_FILE,
  CALENDAR_SCOPE,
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

const CLIENT = { clientId: "client-1", clientSecret: "client-secret-1" };
const ME = "me@example.com";
const BOTH = [CALENDAR_SCOPE, GMAIL_SCOPE].sort();
const store = (g: FakeGoogle, data = folder(), wanted = BOTH) => ({ data, accounts: new GoogleAccounts({ dataDir: data, fetcher: g.fetcher, wanted: () => wanted, log: () => {} }) });

describe("the store", () => {
  test("one entry per account, readable by the person only; what is shown has no token and no secret", () => {
    const data = folder();
    const file = writeAccounts(data, withGrant([], ME, { ...CLIENT, refreshToken: "r-1", scopes: [CALENDAR_SCOPE] }));
    expect(file).toBe(join(data, ACCOUNTS_FILE));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const accounts = new GoogleAccounts({ dataDir: data, log: () => {} });
    expect(accounts.list()).toEqual([{ email: ME, scopes: [CALENDAR_SCOPE], linkedAt: expect.any(String) }]);
    expect(JSON.stringify(accounts.list())).not.toMatch(/r-1|client-secret/);
    // A grant of another client is kept beside; one of the same client replaces the old one.
    const two = withGrant(readAccounts(data), ME, { clientId: "own", clientSecret: "s", refreshToken: "r-2", scopes: [GMAIL_SCOPE] });
    expect(two[0]!.grants.map((g) => g.refreshToken)).toEqual(["r-1", "r-2"]);
    expect(withGrant(two, ME, { ...CLIENT, refreshToken: "r-3", scopes: BOTH })[0]!.grants.map((g) => g.refreshToken)).toEqual(["r-2", "r-3"]);
    writeFileSync(file, "not json");
    expect(readAccounts(data)).toEqual([]);
  });
});

describe("linking", () => {
  test("the person's own client: one consent for Calendar and Gmail, offline, PKCE, the scopes given before kept; the address from the id token", async () => {
    const g = fakeGoogle({ email: "Me@Example.com" });
    const s = store(g);
    const l = linkIo(g, [CLIENT.clientId, CLIENT.clientSecret]);
    const linked = await s.accounts.link(l.io);
    const u = new URL(l.opened[0]!);
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: CLIENT.clientId,
      response_type: "code",
      access_type: "offline",
      include_granted_scopes: "true",
      prompt: "select_account consent",
      code_challenge_method: "S256",
    });
    expect(u.searchParams.get("scope")!.split(" ")).toEqual(["openid", "email", ...BOTH]);
    expect(new URL(u.searchParams.get("redirect_uri")!).hostname).toBe("127.0.0.1");
    const exchange = g.tokenPosts()[0]!;
    expect([exchange.get("grant_type"), exchange.get("client_secret"), exchange.get("code")]).toEqual(["authorization_code", CLIENT.clientSecret, "code-1"]);
    expect(exchange.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(linked).toEqual({ email: ME, scopes: BOTH, linkedAt: expect.any(String) });
    expect(readAccounts(s.data)).toEqual([{ email: ME, linkedAt: expect.any(String), grants: [{ ...CLIENT, refreshToken: "refresh-1", scopes: BOTH }] }]);
    // The token from the link is used at once: no refresh.
    expect(await s.accounts.token(ME, GMAIL_SCOPE)).toBe("access-1");
    expect(g.tokenPosts()).toHaveLength(1);
  });

  test("the client is asked for, and offered again with its secret; Google leaving a scope out is said", async () => {
    const g = fakeGoogle({ give: [CALENDAR_SCOPE] });
    const s = store(g);
    const said: string[] = [];
    const first = linkIo(g, ["client-9", "secret-9"]);
    first.io.log = (...p) => said.push(p.join(" "));
    const a = await s.accounts.link(first.io);
    expect(first.asked.map((q) => q.q)).toEqual(["Your Google OAuth client ID (a Desktop app client; how: docs/plugins.md)", "Its client secret"]);
    expect(a).toMatchObject({ scopes: [CALENDAR_SCOPE] });
    expect(said.some((l) => l.includes("Google didn't give Gmail access"))).toBe(true);
    // Linking another: the own client is offered, an empty answer takes it, and its secret is not asked.
    g.state.email = "two@example.com";
    const again = linkIo(g, [""]);
    await s.accounts.link(again.io);
    expect(again.asked).toEqual([
      { q: "Your Google OAuth client ID (a Desktop app client; how: docs/plugins.md)", initial: "client-9" },
    ]);
    expect(g.tokenPosts()[1]!.get("client_secret")).toBe("secret-9");
  });

  test("Google's denial is an error, and nothing is kept", async () => {
    const g = fakeGoogle();
    const s = store(g);
    const l = linkIo(g, [CLIENT.clientId, CLIENT.clientSecret]);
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
    writeAccounts(s.data, withGrant(withGrant([], ME, { clientId: "own", clientSecret: "own-s", refreshToken: "r-cal", scopes: [CALENDAR_SCOPE] }), ME, { ...CLIENT, refreshToken: "r-gm", scopes: [GMAIL_SCOPE] }));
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
    writeAccounts(s.data, withGrant([], ME, { ...CLIENT, refreshToken: "r", scopes: [CALENDAR_SCOPE] }));
    expect(s.accounts.token("nobody@example.com", CALENDAR_SCOPE)).rejects.toThrow("nobody@example.com is not linked to Cleat any more: link it again in Settings → Accounts");
    expect(s.accounts.token(ME, GMAIL_SCOPE)).rejects.toThrow(`${ME} hasn't given Cleat Gmail access: link it again in Settings → Accounts, or press Choose… in the plugin's row, to add it`);
    expect(s.accounts.token(ME, CALENDAR_SCOPE)).rejects.toThrow(`the Google sign-in of ${ME} has expired or was revoked: link it again in Settings → Accounts`);
  });
});

describe("removing", () => {
  test("each grant revoked at Google, then forgotten with its access tokens", async () => {
    const g = fakeGoogle();
    const s = store(g);
    writeAccounts(s.data, withGrant(withGrant([], ME, { clientId: "own", clientSecret: "s", refreshToken: "r-1", scopes: [CALENDAR_SCOPE] }), ME, { ...CLIENT, refreshToken: "r-2", scopes: [GMAIL_SCOPE] }));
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
    writeAccounts(s.data, withGrant([], ME, { ...CLIENT, refreshToken: "r", scopes: [GMAIL_SCOPE] }));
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
      { kind: "gmail", email: ME, ...CLIENT, refreshToken: "gm-r" },
      { kind: "gmail", email: "other@example.com", ...CLIENT, refreshToken: "gm-o" },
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
      { email: ME, linkedAt: expect.any(String), grants: [{ ...CLIENT, refreshToken: "gm-r", scopes: [GMAIL_SCOPE] }, { clientId: "own-1", clientSecret: "own-secret", refreshToken: "cal-r", scopes: [CALENDAR_SCOPE] }] },
      { email: "other@example.com", linkedAt: expect.any(String), grants: [{ ...CLIENT, refreshToken: "gm-o", scopes: [GMAIL_SCOPE] }] },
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

const realFetch = globalThis.fetch;

const runners: Runner[] = [];
afterAll(async () => {
  for (const r of runners) await r.stop();
});

/** A plugin of the person's that reads Google: its view says which accounts gave the scope, and that each has a token. */
const reader = (title: string, scope: string) => `export default {
  title: "${title}",
  google: ["${scope}"],
  async view(ctx) {
    const rows = [];
    for (const a of await ctx.google.accounts()) if (a.scopes.includes("${scope}")) rows.push({ title: a.email, meta: (await ctx.google.token(a.email, "${scope}")) ? "read" : "" });
    return { sections: [{ rows }] };
  },
};`;

/** A runner over `dir` with the fake Google and two plugins of the person's, on when `on`. */
function runner(g: FakeGoogle, o: { dir?: string; on?: boolean } = {}) {
  const dir = o.dir ?? folder();
  const env = { CLEAT_CONFIG: join(dir, "config.json"), CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0", CLEAT_FAKE_AGENT: "1" };
  writeFileSync(env.CLEAT_CONFIG, JSON.stringify({ workspaces: [], plugins: { calendar: { enabled: o.on === true }, codes: { enabled: o.on === true } } }));
  for (const [id, title, scope] of [["calendar", "Calendar", CALENDAR_SCOPE], ["codes", "Codes", GMAIL_SCOPE]] as const) {
    mkdirSync(join(dir, "plugins", id), { recursive: true });
    writeFileSync(join(dir, "plugins", id, "plugin.ts"), reader(title, scope));
  }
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
    const t = runner(g, { on: true });
    await t.r.pluginsLoaded;
    const ws = await connect(t.r);
    expect((await (await t.get("/api/accounts/google")).json()) as GoogleAccountsResponse).toEqual({ accounts: [], scopes: BOTH });
    const start = await t.post("/api/logins", { google: true });
    expect(start.status).toBe(201);
    const { login } = (await start.json()) as LoginResponse;
    expect(login).toMatchObject({ target: { google: true }, title: "Google account", status: "running" });
    const read = async () => ((await (await t.get(`/api/logins/${login.id}`)).json()) as LoginResponse).login;
    const asked = await until(async () => (await read()).question);
    await t.post(`/api/logins/${login.id}/answer`, { question: asked.id, value: CLIENT.clientId });
    const secret = await until(async () => {
      const q = (await read()).question;
      return q && q.id !== asked.id && q;
    });
    expect(secret.kind).toBe("secret");
    await t.post(`/api/logins/${login.id}/answer`, { question: secret.id, value: CLIENT.clientSecret });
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
    expect(JSON.parse(text).accounts).toEqual([{ email: ME, scopes: BOTH, linkedAt: expect.any(String) }]);
    expect(text).not.toMatch(/refresh|client-secret|secret/);
    await ws.waitFor((m) => m.type === "google_accounts" && m.accounts.some((a) => a.email === ME));
    expect(JSON.stringify(ws.messages)).not.toMatch(/refresh-1|client-secret/);
    ws.close();
    // With only Calendar on, a link asks for Calendar's scope.
    await realFetch(`${t.r.url}/api/plugins/codes`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) });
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

  test("accounts linked before keep working after the import, each with its own client; Remove stops both and forgets the tokens", async () => {
    const g = fakeGoogle({ email: ME });
    const dir = folder();
    legacy(join(dir, "data"));
    const t = runner(g, { dir, on: true });
    await t.r.pluginsLoaded;
    const accounts = ((await (await t.get("/api/accounts/google")).json()) as GoogleAccountsResponse).accounts;
    expect(accounts.map((a) => [a.email, a.scopes])).toEqual([
      [ME, BOTH],
      ["other@example.com", [GMAIL_SCOPE]],
    ]);
    const read = async (id: string) => {
      const v = await t.view(id);
      expect(v.error).toBeNull();
      return v.view!.sections.flatMap((x) => x.rows.map((r) => r.title));
    };
    expect(await read("calendar")).toEqual([ME]);
    expect(await read("codes")).toEqual([ME, "other@example.com"]);
    expect(g.tokenPosts().some((p) => p.get("refresh_token") === "cal-r" && p.get("client_id") === "own-1")).toBe(true);
    expect(g.tokenPosts().some((p) => p.get("refresh_token") === "gm-r" && p.get("client_id") === CLIENT.clientId)).toBe(true);
    const removed = await t.post("/api/accounts/google/remove", { email: ME });
    expect((await removed.json()) as GoogleRemoveResponse).toEqual({ accounts: [expect.objectContaining({ email: "other@example.com" })], revoked: true });
    expect(g.revokes().sort()).toEqual(["cal-r", "gm-r"]);
    expect(readFileSync(join(t.data, ACCOUNTS_FILE), "utf8")).not.toMatch(/cal-r|gm-r/);
    expect(await read("calendar")).toEqual([]);
    expect(await read("codes")).toEqual(["other@example.com"]);
  });
});

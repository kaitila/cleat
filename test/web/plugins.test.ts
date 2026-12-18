// The plugins on the pages (D0057): the dock's tabs and the Settings section. Their pure logic, that
// the runner serves their modules, and the rule a reader can't see on the page: a plugin's text never
// becomes markup.
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { iconFor, LIVE_SEARCH_MS, safeUrl, SESSIONS, statusLine, tabLabel, tabsOf } from "../../src/web/dock-plugins.js";
import { opens, withRow } from "../../src/web/plugin-rows.js";
import { fieldGroups } from "../../src/web/plugin-details.js";
import { initialsOf, pictureUrl } from "../../src/web/avatar.js";
import { connectLabel, FILTER_FROM, matchesFilter, pluginCount, pluginLine, pluginNeeds, pluginUses, toolWords } from "../../src/web/settings-plugins.js";
import { ownLogins } from "../../src/web/settings-accounts.js";
import { loginView, openable } from "../../src/web/login-dialog.js";
import type { LoginState } from "../../src/shared/protocol";
import { ICON_KEYS } from "../../src/web/tool-icons.js";
import { PLUGIN_ICONS } from "../../src/shared/protocol";
import { testRunner } from "../runner/helpers";

const WEB = join(import.meta.dir, "..", "..", "src", "web");
const source = (file: string) => readFileSync(join(WEB, file), "utf8");
const noComments = (js: string) => js.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the dock's tabs", () => {
  test("every plugin icon is one the tool icons draw", () => {
    for (const icon of PLUGIN_ICONS) expect(ICON_KEYS).toContain(iconFor(icon));
    expect(iconFor("note")).toBe("page");
    expect(iconFor("calendar")).toBe("calendar");
  });

  test("a tab for each plugin that is on, loads, and has a view or a search", () => {
    const p = (id: string, extra: Record<string, unknown> = {}) => ({ id, enabled: true, error: null, view: true, search: false, ...extra });
    const list = [p("a"), p("off", { enabled: false }), p("broken", { error: "x" }), p("neither", { view: false }), p("search", { view: false, search: true }), null];
    expect(tabsOf(list).map((t) => (t as { id: string }).id)).toEqual(["a", "search"]);
    expect(tabsOf(undefined)).toEqual([]);
    expect(tabsOf("x")).toEqual([]);
    expect(SESSIONS).toBe("sessions");
    expect(LIVE_SEARCH_MS).toBeGreaterThan(0);
  });

  test("a tab's tooltip writes its hotkey in the platform's keys, not the accelerator", () => {
    expect(tabLabel({ title: "Calendar", hotkey: "CommandOrControl+Alt+K" }, true)).toBe("Calendar (⌘⌥K)");
    expect(tabLabel({ title: "Calendar", hotkey: "CommandOrControl+Alt+K" }, false)).toBe("Calendar (Ctrl+Alt+K)");
    expect(tabLabel({ title: "Calendar", hotkey: null }, true)).toBe("Calendar");
    expect(tabLabel({ title: "Calendar" }, true)).toBe("Calendar");
  });

  test("the status line: when, and that it loads or failed", () => {
    const now = Date.parse("2026-11-27T12:00:00Z");
    const at = "2026-11-27T11:55:00Z";
    expect(statusLine(null)).toBe("");
    expect(statusLine({ view: null, at: null, loading: true, error: null }, now)).toBe("Loading…");
    expect(statusLine({ view: {}, at, loading: true, error: null }, now)).toBe("Updated 5m · updating…");
    expect(statusLine({ view: {}, at, loading: false, error: null }, now)).toBe("Updated 5m");
    expect(statusLine({ view: {}, at, loading: false, error: "down" }, now)).toBe("Updated 5m · the last update failed");
    expect(statusLine({ view: null, at: null, loading: false, error: "the calendar is down" }, now)).toBe("Failed: the calendar is down");
  });

  test("only http and https links are opened", () => {
    expect(safeUrl("https://cleat.example/a b")).toBe("https://cleat.example/a%20b");
    expect(safeUrl("http://cleat.example/")).toBe("http://cleat.example/");
    for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "file:///etc/passwd", "/relative", "", null, undefined, 3]) expect(safeUrl(bad)).toBeNull();
  });

  test("a plugin's text is set as text, never as markup", () => {
    for (const file of ["dock-plugins.js", "plugin-rows.js", "plugin-details.js", "avatar.js", "settings-plugins.js", "login-dialog.js"]) {
      const js = noComments(source(file));
      expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\.html\s*=/);
    }
  });

  test("a search-only tab runs the empty search when shown, so its hint shows; once", () => {
    const js = noComments(source("dock-plugins.js"));
    expect(js).toContain('else if (p?.search && !find.value.trim() && searches.get(p.id)?.query !== "") void search("");');
  });

  test("a row's link goes through safeUrl before it becomes an href", () => {
    const js = noComments(source("plugin-rows.js"));
    expect(js).toContain("const url = row.url ? safeUrl(row.url) : null;");
    expect(js.match(/\.href = /g)).toEqual([".href = "]);
    const details = noComments(source("plugin-details.js"));
    expect(details).toContain("const url = safeUrl(l.url);\n    if (!url) continue;");
    expect(details.match(/\.href = /g)).toEqual([".href = "]);
    expect(noComments(source("dock-plugins.js"))).not.toContain(".href = ");
  });

  test("a row opens only with a key of its own and a plugin that gives details", () => {
    expect(opens({ details: true }, { more: "ada" })).toBe(true);
    // A plugin without details(), and one from a runner from before them.
    for (const plugin of [{ details: false }, {}, null]) expect(opens(plugin, { more: "ada" })).toBe(false);
    for (const row of [{}, { more: "" }, { more: 3 }, null]) expect(opens({ details: true }, row)).toBe(false);
  });

  test("an opened row's link and Ask come after the plugin's own links", () => {
    const link = { label: "Profile", url: "https://cleat.example/p" };
    expect(withRow({ links: [link] }, { url: "https://cleat.example/row", task: "Tell me" })).toEqual({ links: [link, { label: "Open link", url: "https://cleat.example/row" }], task: "Tell me" });
    expect(withRow({ text: "x" }, {})).toEqual({ text: "x", links: [] });
  });

  test("an avatar's initials are a name's first and last words' first letters (D0068)", () => {
    expect(initialsOf("Ada Lovelace")).toBe("AL");
    expect(initialsOf("ada king lovelace")).toBe("AL");
    expect(initialsOf("Acme")).toBe("A");
    expect(initialsOf("Bo Example (you)")).toBe("BE");
    expect(initialsOf("Émile Zola")).toBe("ÉZ");
    expect(initialsOf("  ")).toBe("");
    expect(initialsOf(undefined)).toBe("");
  });

  test("a picture is loaded from the runner only, and only from a plugin that gives pictures (D0068)", () => {
    expect(pictureUrl({ id: "crm", pictures: true }, "a/b?c")).toBe("/api/plugins/crm/picture?key=a%2Fb%3Fc");
    for (const plugin of [{ id: "crm", pictures: false }, { id: "crm" }, null]) expect(pictureUrl(plugin, "ada")).toBeNull();
    for (const key of ["", undefined, 3]) expect(pictureUrl({ id: "crm", pictures: true }, key)).toBeNull();
    // Never a plugin's link.
    expect(noComments(source("avatar.js"))).toContain("img.src = src;");
    expect(noComments(source("plugin-rows.js"))).toContain("src: pictureUrl(plugin, row.avatar.picture)");
  });

  test("fields come in runs of their group, in their order (D0068)", () => {
    const f = (label: string, group?: string) => ({ label, text: "x", ...(group ? { group } : {}) });
    expect(fieldGroups([f("a"), f("b", "Contact"), f("c", "Contact"), f("d", "Career"), f("e", "Contact")]).map((r) => [r.group, r.fields.map((x) => x.label).join("")])).toEqual([
      ["", "a"],
      ["Contact", "bc"],
      ["Career", "d"],
      ["Contact", "e"],
    ]);
    expect(fieldGroups(undefined)).toEqual([]);
  });

  test("an event's details and a row's are drawn by the same code, and the dock clears them whenever it stops being open", () => {
    for (const file of ["timeline.js", "plugin-rows.js"]) expect(source(file)).toContain('import { detailsEl } from "./plugin-details.js";');
    expect(noComments(source("timeline.js"))).not.toContain('"event-fields');
    expect(noComments(source("dock.js"))).toContain('if (next !== "open") deck.closed();');
  });
});

describe("the Settings section", () => {
  test("a tool's name in words", () => {
    expect(toolWords("mcp__claude_ai_Google_Calendar__list_events")).toBe("Google Calendar list events");
    expect(toolWords("mcp__my-server__find-things")).toBe("my-server find things");
    expect(toolWords("Bash")).toBe("Bash");
  });

  test("the line under a plugin: built in or yours, whether it is a tab, or why it can't load", () => {
    expect(pluginLine({ error: null, builtIn: true, tools: ["mcp__claude_ai_Example__find_notes"], view: true, search: false })).toBe("Built in");
    expect(pluginLine({ error: null, builtIn: false, tools: [] })).toBe("");
    // Connect beside a plugin with a login (D0077), Reconnect once it says it is signed in.
    expect(connectLabel({ login: true, signedIn: false, error: null })).toBe("Connect");
    expect(connectLabel({ login: true, signedIn: null, error: null })).toBe("Connect");
    expect(connectLabel({ login: true, signedIn: true, error: null })).toBe("Reconnect");
    expect(connectLabel({ login: false, signedIn: null, error: null })).toBeNull();
    expect(connectLabel({ login: true, signedIn: false, error: "broken" })).toBeNull();
    expect(pluginLine({ error: "no default export", builtIn: false, tools: [] })).toBe("Can't be loaded: no default export");
  });

  test("sign-ins live under Accounts (D0082): a plugin's line only says what it still needs", () => {
    const g = ["https://www.googleapis.com/auth/calendar.readonly"];
    const calendar = { error: null, builtIn: true, tools: [], enabled: true, login: true, google: g };
    expect(pluginLine({ ...calendar, signedIn: true })).toBe("Reads your linked Google accounts");
    expect(pluginLine({ ...calendar, signedIn: false })).toBe("Needs a Google account: link one under Accounts");
    expect(pluginNeeds({ ...calendar, signedIn: false })).toBe(true);
    expect(pluginNeeds({ ...calendar, signedIn: true })).toBe(false);
    const own = { error: null, builtIn: false, tools: [], enabled: true, login: true };
    expect(pluginLine({ ...own, signedIn: false })).toBe("Not connected: connect it under Accounts");
    expect(pluginLine({ ...own, signedIn: true })).toBe("");
    expect(pluginNeeds({ ...own, signedIn: false })).toBe(true);
    // Off, or broken: nothing asked of the person.
    expect(pluginLine({ ...calendar, enabled: false, signedIn: false })).toBe("Built in");
    // Its own line of what it gives, when it has one (D0091).
    expect(pluginLine({ ...calendar, enabled: false, signedIn: false, about: "Today's meetings" })).toBe("Today's meetings");
    expect(pluginLine({ ...own, enabled: false, signedIn: false, about: "Notes" })).toBe("Notes");
    expect(pluginNeeds({ ...own, enabled: false, signedIn: false })).toBe(false);
    expect(pluginNeeds({ ...own, error: "broken", signedIn: false })).toBe(false);
    // Accounts lists only the plugins that are on and sign in to something of their own.
    const plugins = [
      { id: "own", enabled: true, error: null, login: true },
      { id: "calendar", enabled: true, error: null, login: true, google: g },
      { id: "off", enabled: false, error: null, login: true },
      { id: "broken", enabled: true, error: "x", login: true },
      { id: "plain", enabled: true, error: null, login: false },
    ];
    expect(ownLogins(plugins).map((p) => p.id)).toEqual(["own"]);
    expect(ownLogins(null)).toEqual([]);
  });

  test("an opened plugin says what it may call", () => {
    expect(pluginUses({ tools: ["mcp__claude_ai_Example__find_notes", "mcp__claude_ai_Example__list_notes"] })).toBe("Uses Example find notes, Example list notes.");
    expect(pluginUses({ tools: [] })).toBe("Calls no tools.");
  });

  test("the filter: every word in the title, the id or the tools, in any case", () => {
    const p = { id: "notes", title: "Team notes", tools: ["mcp__claude_ai_Example__find_notes"] };
    expect(matchesFilter(p, "")).toBe(true);
    expect(matchesFilter(p, "  ")).toBe(true);
    expect(matchesFilter(p, "TEAM")).toBe(true);
    expect(matchesFilter(p, "example find")).toBe(true);
    expect(matchesFilter(p, "team crm")).toBe(false);
  });

  test("the count over many plugins, and while the filter narrows them", () => {
    const list = Array.from({ length: 20 }, (_, i) => ({ enabled: i % 2 === 0, error: i === 0 ? "broken" : null }));
    expect(pluginCount(list, 20)).toBe("20 plugins, 9 on");
    expect(pluginCount(list, 3)).toBe("3 of 20");
    expect(pluginCount(list.slice(1, 2), 1)).toBe("1 plugin, 0 on");
    expect(FILTER_FROM).toBeGreaterThan(3);
  });
});

describe("served by the runner", () => {
  const runner = testRunner();
  afterAll(() => runner.stop());

  test("the plugin modules and the icons they import", async () => {
    for (const file of ["dock-plugins.js", "plugin-rows.js", "plugin-details.js", "avatar.js", "timeline.js", "settings-plugins.js", "tool-icons.js"]) {
      const res = await runner.get(`/assets/${file}`);
      expect(res.status).toBe(200);
    }
    const imports = (file: string) => [...source(file).matchAll(/from "\.\/([^"]+)"/g)].map((m) => m[1]!);
    for (const file of [...imports("dock-plugins.js"), ...imports("settings-plugins.js")]) expect((await runner.get(`/assets/${file}`)).status).toBe(200);
  });
});

describe("the sign-in dialog's view (D0077)", () => {
  const base: LoginState = { id: "l", target: { agent: "claude" }, title: "Claude Code", status: "running", url: null, open: true, question: null, code: false, lines: [], result: null, startedAt: "2026-12-15T00:00:00Z", version: 1 };

  test("while it runs: starting, then the page, then the code box; Cancel", () => {
    expect(loginView(base)).toMatchObject({ heading: "Sign in to Claude Code", status: "Starting…", link: null, code: false, close: "Cancel", retry: false });
    const withUrl = { ...base, url: "https://claude.com/oauth?x=1", lines: ["visit: https://claude.com/oauth?x=1"] };
    expect(loginView(withUrl)).toMatchObject({ status: "Finish in your browser: the sign-in page opened there.", link: "https://claude.com/oauth?x=1", lines: ["visit: https://claude.com/oauth?x=1"] });
    expect(loginView({ ...withUrl, open: false }).status).toBe("Finish in your browser, on the sign-in page.");
    expect(loginView({ ...withUrl, code: true })).toMatchObject({ code: true, status: "Sign in on the page that opened, then paste the code it shows." });
  });

  test("a plugin's question; how it ended, in its tone, with Close", () => {
    const question = { id: "q", text: "Which?", kind: "choice" as const, choices: [{ value: "a", label: "A" }], initial: "" };
    const plugin = { ...base, target: { plugin: "codes" }, title: "Codes", question };
    // A question speaks for itself: no status line beside it.
    expect(loginView(plugin)).toMatchObject({ heading: "Connect Codes", status: "", question });
    expect(loginView({ ...plugin, status: "done", result: "added a@b.c", question: null })).toMatchObject({ status: "added a@b.c", tone: "ok", close: "Close", question: null, retry: false });
    expect(loginView({ ...plugin, status: "failed", result: "Google said no" })).toMatchObject({ status: "It didn't work: Google said no", tone: "error", question: null });
    expect(loginView({ ...plugin, status: "failed", result: null }).status).toBe("It didn't work.");
    expect(loginView({ ...base, status: "cancelled", result: "Cancelled.", code: true })).toMatchObject({ status: "Cancelled.", tone: "muted", code: false, retry: false });
  });

  test("linking a Google account has its own heading", () => {
    expect(loginView({ ...base, target: { google: true }, title: "Google" }).heading).toBe("Link a Google account");
  });

  test("a failed sign-in offers Try again and no link to the page", () => {
    const failed = loginView({ ...base, status: "failed", url: "https://accounts.example/sign-in", result: "the code was wrong" });
    expect(failed).toMatchObject({ retry: true, link: null, code: false, close: "Close" });
    expect(loginView({ ...base, status: "done", url: "https://accounts.example/sign-in" }).link).toBeNull();
  });

  test("only an http or https page is a link", () => {
    expect(openable("https://x.example/")).toBe(true);
    expect(openable("javascript:alert(1)")).toBe(false);
    expect(openable("not a url")).toBe(false);
    expect(loginView({ ...base, url: "file:///etc/passwd" }).link).toBeNull();
  });
});

// The first run's pure logic (src/web/welcome-model.js, D0079, D0085) and its markup's promises.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentsResponse } from "../../src/shared/protocol";
import { accountsFor, agentName, doneWords, dotsOf, firstSteps, pluginChoices, folderRows, loginStep, nameFor, nextStep, signInRow, tilde, typedPath, withFolder, withoutFolder } from "../../src/web/welcome-model.js";

const WEB = join(import.meta.dir, "..", "..", "src", "web");

describe("folders", () => {
  test("a folder is named after itself, -2 when taken, as cleat setup names it", () => {
    expect(nameFor("/h/code/app", [])).toBe("app");
    expect(nameFor("/h/other/app", ["app"])).toBe("app-2");
    expect(nameFor("/h/x/app", ["app", "app-2"])).toBe("app-3");
    expect(nameFor("/", [])).toBe("home");
  });

  test("added at the end once, taken away by its folder", () => {
    const one = withFolder([], "/h/app");
    expect(one).toEqual([{ name: "app", path: "/h/app" }]);
    expect(withFolder(one, "/h/app")).toBe(one);
    const two = withFolder(one, "/h/b/app");
    expect(two).toEqual([{ name: "app", path: "/h/app" }, { name: "app-2", path: "/h/b/app" }]);
    expect(withoutFolder(two, "/h/app")).toEqual([{ name: "app-2", path: "/h/b/app" }]);
  });

  test("rows keep the order they were first shown in, on or off, then any other workspace", () => {
    const rows = folderRows(["/h/work", "/h/app"], [{ name: "x", path: "/h/app" }, { name: "far", path: "/srv/far" }], "/h");
    expect(rows).toEqual([
      { path: "/h/work", label: "~/work", on: false, name: "" },
      { path: "/h/app", label: "~/app", on: true, name: "x" },
      { path: "/srv/far", label: "/srv/far", on: true, name: "far" },
    ]);
  });

  test("paths: ~ for home both ways, no trailing slash, nothing for blank", () => {
    expect(tilde("/h", "/h")).toBe("~");
    expect(tilde("/h/a", "/h")).toBe("~/a");
    expect(tilde("/hh/a", "/h")).toBe("/hh/a");
    expect(typedPath("  ~/code/app/ ", "/h")).toBe("/h/code/app");
    expect(typedPath("~", "/h")).toBe("/h");
    expect(typedPath("/", "/h")).toBe("/");
    expect(typedPath("   ", "/h")).toBe("");
  });
});

describe("the login step", () => {
  const response = (over: Partial<AgentsResponse["agents"][number]>): AgentsResponse => ({ agents: [{ agent: "claude", installed: true, version: "2.1.0", loggedIn: false, login: "out", reason: null, detail: "2.1.0, not logged in", fix: "Press Log in.", ...over }], checkedAt: "" });

  test("offers Sign in while the agent is installed and not signed in; done once it is", () => {
    expect(loginStep(response({}), "claude")).toEqual({ done: false, name: "Claude Code", detail: "Sessions run on it.", action: true });
    expect(loginStep(response({ loggedIn: true, plan: "Claude Max" }), "claude")).toEqual({ done: true, name: "Claude Code", detail: "Signed in · Claude Max", action: false });
    expect(loginStep(response({ loggedIn: true }), "claude")).toMatchObject({ done: true, detail: "Signed in" });
  });

  test("no Log in for an agent that isn't installed, nor before the status is in", () => {
    expect(loginStep(response({ installed: false, fix: "cleat update installs it again." }), "claude")).toMatchObject({ done: false, action: false, detail: "Not installed. cleat update installs it again." });
    expect(loginStep(null, "codex")).toEqual({ done: false, name: "Codex", detail: "Checking…", action: false });
    expect(agentName("codex")).toBe("Codex");
  });
});

describe("the first run's steps (D0085)", () => {
  const plugin = (over: object) => ({ id: "x", title: "X", enabled: true, error: null, login: false, google: [] as string[], ...over });
  const calendar = plugin({ id: "calendar", google: ["https://www.googleapis.com/auth/calendar.readonly"], login: true });
  const own = plugin({ id: "own", login: true });

  test("Accounts only when a plugin that is on uses one: Google for its scopes, a row for its own login", () => {
    expect(firstSteps([])).toEqual(["setup", "signin", "workspaces", "shortcut", "done"]);
    expect(firstSteps([plugin({})])).not.toContain("accounts");
    expect(firstSteps([{ ...calendar, enabled: false }, { ...own, error: "broken" }])).not.toContain("accounts");
    expect(firstSteps([calendar])).toEqual(["setup", "signin", "workspaces", "accounts", "shortcut", "done"]);
    expect(accountsFor([calendar, plugin({})])).toEqual({ google: true, own: [] });
    expect(accountsFor([own])).toEqual({ google: false, own: [own] });
    expect(accountsFor(null)).toEqual({ google: false, own: [] });
  });

  test("Plugins (D0091): every plugin with a tab, on or off, before Accounts so one consent covers them all", () => {
    const tabbed = { ...calendar, enabled: false, view: true, title: "Calendar", about: "Today's meetings" };
    const codes = plugin({ id: "codes", title: "Codes", search: true, enabled: false });
    expect(pluginChoices([tabbed, codes, plugin({ id: "nothing" }), { ...codes, id: "broken", error: "x" }])).toEqual([
      { id: "calendar", title: "Calendar", about: "Today's meetings", on: false },
      { id: "codes", title: "Codes", about: "", on: false },
    ]);
    expect(firstSteps([tabbed])).toEqual(["setup", "signin", "workspaces", "plugins", "shortcut", "done"]);
    // Turned on there: Accounts comes right after it.
    const on = firstSteps([{ ...tabbed, enabled: true }]);
    expect(on).toEqual(["setup", "signin", "workspaces", "plugins", "accounts", "shortcut", "done"]);
    expect(nextStep(on, "plugins")).toBe("accounts");
    expect(nextStep(firstSteps([tabbed]), "plugins")).toBe("shortcut");
    expect(nextStep(on, "workspaces")).toBe("plugins");
  });

  test("Done says what was left for later, and where plugins are", () => {
    const out: AgentsResponse = { agents: [{ agent: "claude", installed: true, version: "2", loggedIn: false, login: "out" as const, reason: null, detail: "", fix: "" }], checkedAt: "" };
    const inn: AgentsResponse = { agents: [{ ...out.agents[0]!, loggedIn: true }], checkedAt: "" };
    const cal = { ...calendar, title: "Calendar" };
    expect(doneWords(inn, "claude", [], [])).toMatchObject({ title: "You're set.", later: false });
    expect(doneWords(inn, "claude", [], []).plugins).toContain("Settings → Plugins");
    expect(doneWords(out, "claude", [], [])).toMatchObject({ title: "Almost set.", later: true });
    expect(doneWords(out, "claude", [], []).line).toContain("Sign in to Claude Code");
    expect(doneWords(inn, "claude", [cal], []).line).toBe("Calendar waits for an account: Settings → Accounts.");
    expect(doneWords(inn, "claude", [cal], [{ email: "me@example.com" }]).later).toBe(false);
    expect(doneWords(inn, "claude", [{ ...own, title: "Mail", signedIn: false }], []).line).toContain("Mail waits");
  });

  test("only the agent signed out, on a config that isn't new: Sign in alone, and no dots", () => {
    expect(firstSteps([calendar], true)).toEqual(["signin"]);
    expect(dotsOf(["signin"], "signin")).toEqual([]);
  });

  test("the dots: one per step between Set up and Done, the current one marked, the ones behind it lit", () => {
    const steps = firstSteps([calendar]);
    expect(dotsOf(steps, "setup")).toEqual([]);
    expect(dotsOf(steps, "done")).toEqual([]);
    expect(dotsOf(steps, "workspaces")).toEqual([
      { step: "signin", current: false, past: true },
      { step: "workspaces", current: true, past: false },
      { step: "accounts", current: false, past: false },
      { step: "shortcut", current: false, past: false },
    ]);
    expect(dotsOf(firstSteps([]), "signin")).toHaveLength(3);
  });

  test("the next step, over one that is left out or went away meanwhile", () => {
    expect(nextStep(firstSteps([]), "workspaces")).toBe("shortcut");
    expect(nextStep(firstSteps([calendar]), "workspaces")).toBe("accounts");
    expect(nextStep(firstSteps([]), "accounts")).toBe("shortcut");
    expect(nextStep(firstSteps([]), "shortcut")).toBe("done");
  });

  test("the sign-in row's words, from its start to its end", () => {
    const out: AgentsResponse = { agents: [{ agent: "claude", installed: true, version: "2", loggedIn: false, login: "out" as const, reason: null, detail: "", fix: "" }], checkedAt: "" };
    const inn: AgentsResponse = { agents: [{ ...out.agents[0]!, loggedIn: true, plan: "Claude Max" }], checkedAt: "" };
    expect(signInRow(out, "claude")).toMatchObject({ line: "Sessions run on it.", button: "Sign in", done: false });
    const unsure = { agents: [{ ...out.agents[0]!, login: "unknown" as const, reason: "claude auth status timed out after 10 s" }], checkedAt: "" };
    expect(signInRow(unsure, "claude")).toMatchObject({ line: "Couldn't check the sign-in: claude auth status timed out after 10 s.", button: "Sign in", done: false });
    expect(signInRow(out, "claude", { status: "running" })).toMatchObject({ line: "Finish in your browser. The sign-in page opened there.", button: null });
    expect(signInRow(out, "claude", { status: "running", code: true }).line).toContain("paste the code");
    expect(signInRow(out, "claude", { status: "failed", result: "bad code" })).toMatchObject({ line: "It didn't work: bad code", button: "Try again", tone: "bad" });
    expect(signInRow(inn, "claude", { status: "done" })).toMatchObject({ line: "Signed in · Claude Max", button: null, done: true });
  });
});

describe("the first run in the dock's page (D0085)", () => {
  const html = readFileSync(join(WEB, "dock.html"), "utf8");
  const first = html.slice(html.indexOf('<section id="first"'), html.indexOf("</section>", html.indexOf('<section id="first"')));

  test("the seven steps in order, all put away until shown, with one primary button at most in each and no dialog", () => {
    const steps = first.split('<div class="first-step"').slice(1);
    expect(steps.map((s) => /data-step="(\w+)"/.exec(s)?.[1] ?? "")).toEqual(["setup", "signin", "workspaces", "plugins", "accounts", "shortcut", "done"]);
    for (const s of steps) {
      expect(s.slice(0, s.indexOf(">"))).toContain("hidden");
      expect((s.match(/class="primary"/g) ?? []).length).toBeLessThanOrEqual(1);
    }
    expect(first).not.toContain("<dialog");
    expect(html).not.toContain("<dialog");
  });

  test("there is no welcome page or window any more", () => {
    for (const f of ["welcome.html", "welcome.css", "welcome.js"]) expect(existsSync(join(WEB, f))).toBe(false);
  });
});

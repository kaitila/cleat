// The first run's pure logic (src/web/welcome-model.js, D0079, D0085, D0093) and its markup's promises.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentsResponse } from "../../src/shared/protocol";
import { accountsFor, accountState, agentName, agentState, doneWords, dotsOf, firstSteps, folderRows, modeLine, nameFor, nextStep, pluginChoices, refusedWords, resumeSteps, signInAgents, signInLine, signInRow, taskNeeds, tilde, typedPath, withFolder, withoutFolder } from "../../src/web/welcome-model.js";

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

type Status = AgentsResponse["agents"][number];
const status = (over: Partial<Status>): Status => ({ agent: "claude", installed: true, version: "2.1.0", loggedIn: false, login: "out", reason: null, detail: "", fix: "", ...over });
const answer = (...agents: Partial<Status>[]): AgentsResponse => ({ agents: agents.map(status), checkedAt: "" });
const IN = { loggedIn: true, login: "in" as const };
const out = answer({}, { agent: "codex" });
const claudeIn = answer({ ...IN, plan: "Claude Max" }, { agent: "codex" });
const codexIn = answer({}, { ...IN, agent: "codex", plan: "ChatGPT" });
const unsure = answer({ login: "unknown", reason: "claude auth status timed out after 10 s" });

describe("an agent's sign-in", () => {
  test("five states, each in words: a check that failed is not a sign-out (D0073)", () => {
    expect(agentState(out, "claude")).toEqual({ state: "out", name: "Claude Code", line: "Not signed in" });
    expect(agentState(claudeIn, "claude")).toEqual({ state: "in", name: "Claude Code", line: "Signed in · Claude Max" });
    expect(agentState(answer(IN), "claude").line).toBe("Signed in");
    expect(agentState(unsure, "claude")).toMatchObject({ state: "unknown", line: "Couldn't check the sign-in: claude auth status timed out after 10 s" });
    expect(agentState(answer({ installed: false, fix: "cleat update installs it again." }), "claude")).toMatchObject({ state: "missing", line: "Not installed. cleat update installs it again." });
    expect(agentState(null, "codex")).toEqual({ state: "asking", name: "Codex", line: "Checking…" });
    expect(agentName("codex")).toBe("Codex");
  });

  test("the config's agent first, then the other when it is there; its own alone on an old config", () => {
    expect(signInAgents(out, "claude")).toEqual(["claude", "codex"]);
    expect(signInAgents(out, "codex")).toEqual(["codex", "claude"]);
    expect(signInAgents(answer({}, { agent: "codex", installed: false }), "claude")).toEqual(["claude"]);
    expect(signInAgents(answer({}), "claude")).toEqual(["claude"]);
    expect(signInAgents(out, "codex", true)).toEqual(["codex"]);
    expect(signInLine(["claude", "codex"])).toContain("One is enough");
    expect(signInLine(["codex"])).toContain("Codex");
    expect(signInLine(["codex"])).not.toContain("Claude");
  });

  test("the row's words, from its start to its end, always with a next move", () => {
    expect(signInRow(out, "claude")).toMatchObject({ line: "Not signed in", button: "Sign in", action: "start", done: false });
    expect(signInRow(unsure, "claude")).toMatchObject({ button: "Check again", action: "check" });
    expect(signInRow(out, "claude", { status: "running" })).toMatchObject({ line: "Starting…", button: "Cancel" });
    expect(signInRow(out, "claude", { status: "running", url: "https://a.example" }).line).toBe("Finish on the page in your browser.");
    expect(signInRow(out, "claude", { status: "running", url: "https://a.example", code: true }).line).toContain("paste the code");
    expect(signInRow(out, "claude", { status: "running", url: "https://a.example", lines: ["Code given: checking it…"] }).line).toBe("Checking the code…");
    const agent = { target: { agent: "claude" } };
    expect(signInRow(out, "claude", { ...agent, status: "failed", result: "Claude Code's sign-in ended without signing in: OAuth error: Invalid code" })).toMatchObject({ line: "Didn't sign in: OAuth error: Invalid code", button: "Try again", tone: "bad" });
    expect(signInRow(out, "claude", { ...agent, status: "failed", result: "Codex's login ended without logging in (exit 1)" }).line).toBe("Didn't sign in");
    // Cancelled by the person it is as before; given up on by the runner, it says so.
    expect(signInRow(out, "claude", { ...agent, status: "cancelled", result: "Cancelled." })).toMatchObject({ line: "Not signed in", button: "Sign in" });
    expect(signInRow(out, "claude", { ...agent, status: "cancelled", result: "It waited too long: start it again." })).toMatchObject({ line: "Didn't sign in: it took too long", button: "Try again" });
    expect(signInRow(claudeIn, "claude", { status: "done" })).toMatchObject({ line: "Signed in · Claude Max", button: null, done: true });
  });

  test("signed in to the other one already: it is offered as it is", () => {
    expect(signInRow(codexIn, "codex", null, false)).toMatchObject({ line: "Signed in · ChatGPT", button: "Use Codex", action: "use", done: false });
    expect(signInRow(codexIn, "codex", null, true)).toMatchObject({ button: null, done: true });
  });
});

describe("the first run's steps (D0085, D0093)", () => {
  const plugin = (over: object) => ({ id: "x", title: "X", enabled: true, error: null, login: false, google: [] as string[], ...over });
  const calendar = plugin({ id: "calendar", title: "Calendar", google: ["https://www.googleapis.com/auth/calendar.readonly"], login: true, view: true });
  const own = plugin({ id: "own", title: "Mail", login: true });

  test("only what isn't answered yet", () => {
    expect(firstSteps({ agents: out, plugins: [calendar] })).toEqual(["signin", "workspaces", "plugins", "task", "done"]);
    expect(firstSteps({ agents: claudeIn, plugins: [calendar] })).toEqual(["workspaces", "plugins", "task", "done"]);
    expect(firstSteps({ agents: claudeIn, workspaces: [{}] })).toEqual(["task", "done"]);
    // The config's agent decides: signed in to the other one alone, it still asks.
    expect(firstSteps({ agents: claudeIn, agent: "codex", workspaces: [{}] })).toEqual(["signin", "task", "done"]);
    expect(firstSteps({ agents: codexIn, agent: "codex", workspaces: [{}] })).toEqual(["task", "done"]);
    // A check that failed asks nobody to sign in again (D0073).
    expect(firstSteps({ agents: unsure, workspaces: [{}] })).toEqual(["task", "done"]);
    expect(firstSteps({ agents: out, plugins: [calendar], again: true })).toEqual(["signin"]);
  });

  test("a restart goes on at the same step, with the same dots", () => {
    const all = firstSteps({ agents: out, plugins: [calendar] });
    expect(resumeSteps(all, null)).toEqual({ steps: all, at: "signin" });
    const later = firstSteps({ agents: claudeIn, workspaces: [{}], plugins: [calendar] });
    expect(later).toEqual(["plugins", "task", "done"]);
    expect(resumeSteps(later, { steps: all, at: "plugins" })).toEqual({ steps: all, at: "plugins" });
    // A folder is on already, but the person was still choosing.
    expect(resumeSteps(later, { steps: all, at: "workspaces" }).at).toBe("workspaces");
    // Signed in while it was away: that step is behind them.
    expect(resumeSteps(firstSteps({ agents: claudeIn, plugins: [calendar] }), { steps: all, at: "signin" }).at).toBe("workspaces");
    // Left for later, it stays so.
    expect(resumeSteps(all, { steps: all, at: "task" }).at).toBe("task");
    // Signed out since: that comes first.
    expect(resumeSteps(all, { steps: ["workspaces", "plugins", "task", "done"], at: "plugins" }).at).toBe("signin");
    // The plugins are gone, or what was kept is nonsense.
    expect(resumeSteps(["task", "done"], { steps: all, at: "plugins" }).at).toBe("task");
    for (const bad of [{}, { steps: "x", at: "task" }, { steps: ["nope"], at: "nope" }, { steps: all, at: "done" }, 3]) expect(resumeSteps(all, bad)).toEqual({ steps: all, at: "signin" });
  });

  test("the accounts under Plugins: Google once for all that read it, a row for each login of its own", () => {
    expect(accountsFor([calendar, plugin({})])).toEqual({ google: true, own: [] });
    expect(accountsFor([own])).toEqual({ google: false, own: [own] });
    expect(accountsFor([{ ...calendar, enabled: false }, { ...own, error: "broken" }])).toEqual({ google: false, own: [] });
    expect(accountsFor(null)).toEqual({ google: false, own: [] });
    const w = { idle: "Calendar reads it", verb: "Link", ready: false, done: "me@example.com" };
    expect(accountState(null, w)).toMatchObject({ line: "Calendar reads it", button: "Link" });
    expect(accountState({ status: "running" }, w)).toMatchObject({ button: "Cancel" });
    expect(accountState({ status: "failed", result: "access denied", target: { google: true } }, w)).toMatchObject({ line: "Didn't link: access denied", button: "Try again", tone: "bad" });
    expect(accountState(null, { ...w, ready: true })).toMatchObject({ line: "me@example.com", button: null, done: true });
  });

  test("every plugin with a tab is offered, on or off (D0091)", () => {
    const tabbed = { ...calendar, enabled: false, about: "Today's meetings" };
    const codes = plugin({ id: "codes", title: "Codes", search: true, enabled: false });
    expect(pluginChoices([tabbed, codes, plugin({ id: "nothing" }), { ...codes, id: "broken", error: "x" }])).toEqual([
      { id: "calendar", title: "Calendar", about: "Today's meetings", on: false },
      { id: "codes", title: "Codes", about: "", on: false },
    ]);
  });

  test("what stops a first task, each with the way to it", () => {
    expect(taskNeeds(claudeIn, "claude", [{}])).toEqual([]);
    expect(taskNeeds(out, "codex", []).map((n) => [n.key, n.button, n.stops])).toEqual([["signin", "Sign in", true], ["workspaces", "Choose a folder", true]]);
    expect(taskNeeds(out, "codex", [{}])[0]!.name).toBe("Codex isn't signed in");
    // Not known, and keys another program has, stop nothing.
    expect(taskNeeds(unsure, "claude", [{}], true).map((n) => [n.key, n.stops])).toEqual([["check", false], ["keys", false]]);
  });

  test("the last word says what was left for later, with no full stop after its title", () => {
    expect(doneWords(claudeIn, "claude", [])).toMatchObject({ title: "You're set", later: false });
    expect(doneWords(out, "claude", [])).toMatchObject({ title: "Almost set", line: "Tasks need Claude Code signed in: Settings\u00a0→\u00a0Accounts.", later: true });
    expect(doneWords(claudeIn, "claude", [], [], []).line).toBe("Tasks need a folder: Settings\u00a0→\u00a0Workspaces.");
    expect(doneWords(claudeIn, "claude", [calendar], []).line).toBe("Calendar waits for an account: Settings\u00a0→\u00a0Accounts.");
    expect(doneWords(claudeIn, "claude", [calendar], [{ email: "me@example.com" }]).later).toBe(false);
    expect(doneWords(claudeIn, "claude", [{ ...own, signedIn: false }], []).line).toContain("Mail waits");
  });

  test("the dots: one per step but the last word, the current one marked, the ones behind it lit; none for a step alone", () => {
    const steps = firstSteps({ agents: out, plugins: [calendar] });
    expect(dotsOf(steps, "done")).toEqual([]);
    expect(dotsOf(steps, "workspaces")).toEqual([
      { step: "signin", current: false, past: true },
      { step: "workspaces", current: true, past: false },
      { step: "plugins", current: false, past: false },
      { step: "task", current: false, past: false },
    ]);
    expect(dotsOf(["signin"], "signin")).toEqual([]);
    expect(dotsOf(["task", "done"], "task")).toEqual([]);
    expect(nextStep(steps, "signin")).toBe("workspaces");
    expect(nextStep(firstSteps({ agents: out }), "workspaces")).toBe("task");
    expect(nextStep(steps, "task")).toBe("done");
  });

  test("what tasks may do by themselves is true of the agent they run on", () => {
    expect(modeLine("claude", "auto")).toContain("asks when it isn't sure");
    expect(modeLine("claude", "default")).toContain("waits for you");
    expect(modeLine("codex", "auto")).toContain("without asking");
    expect(modeLine("codex", "default")).toContain("only reads");
  });

  test("a refusal is a sentence, with home written short", () => {
    expect(refusedWords("no folder at /home/me/nowhere", "/home/me")).toBe("No folder at ~/nowhere");
    expect(refusedWords("no folder at /srv/x.", "/")).toBe("No folder at /srv/x");
    expect(refusedWords(null, "/h")).toBe("That didn't save");
  });
});

describe("the first run in the dock's page (D0085)", () => {
  const html = readFileSync(join(WEB, "dock.html"), "utf8");
  const first = html.slice(html.indexOf('<section id="first"'), html.indexOf("</section>", html.indexOf('<section id="first"')));

  test("the five steps in order, all put away until shown, with one primary button at most in each and no dialog", () => {
    const steps = first.split('<div class="first-step"').slice(1);
    expect(steps.map((s) => /data-step="(\w+)"/.exec(s)?.[1] ?? "")).toEqual(["signin", "workspaces", "plugins", "task", "done"]);
    for (const s of steps) {
      expect(s.slice(0, s.indexOf(">"))).toContain("hidden");
      expect((s.match(/class="(?:button )?primary"/g) ?? []).length).toBeLessThanOrEqual(1);
      // A title has no full stop, and nothing sits over it.
      expect(/<h2[^>]*>([^<]*)<\/h2>/.exec(s)?.[1]).not.toMatch(/\.$/);
    }
    expect(first).not.toContain("<dialog");
    expect(html).not.toContain("<dialog");
  });

  test("there is no welcome page or window any more", () => {
    for (const f of ["welcome.html", "welcome.css", "welcome.js"]) expect(existsSync(join(WEB, f))).toBe(false);
  });
});

// The welcome page's pure logic (src/web/welcome-model.js, D0079) and its markup's promises.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentsResponse } from "../../src/shared/protocol";
import { agentName, folderRows, loginStep, nameFor, tilde, typedPath, withFolder, withoutFolder } from "../../src/web/welcome-model.js";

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
    expect(loginStep(response({}), "claude")).toEqual({ done: false, name: "Claude Code", detail: "Sessions run on it: sign in to start.", action: true });
    expect(loginStep(response({ loggedIn: true, detail: "2.1.0, logged in" }), "claude")).toEqual({ done: true, name: "Claude Code", detail: "Signed in · 2.1.0", action: false });
    expect(loginStep(response({ loggedIn: true, version: null }), "claude")).toMatchObject({ done: true, detail: "Signed in" });
  });

  test("no Log in for an agent that isn't installed, nor before the status is in", () => {
    expect(loginStep(response({ installed: false, fix: "cleat update installs it again." }), "claude")).toMatchObject({ done: false, action: false, detail: "Not installed. cleat update installs it again." });
    expect(loginStep(null, "codex")).toEqual({ done: false, name: "Codex", detail: "Checking…", action: false });
    expect(agentName("codex")).toBe("Codex");
  });
});

describe("the page", () => {
  const html = readFileSync(join(WEB, "welcome.html"), "utf8");
  const js = readFileSync(join(WEB, "welcome.js"), "utf8");

  test("four steps in order, one primary button (Done), and the sign-in dialog Settings has", () => {
    const steps = [...html.matchAll(/<h2 id="h-[a-z]+" class="section-title"><span class="step">(\d)<\/span>([^<]+?)\s*(?:<span class="muted optional">(optional)<\/span>)?<\/h2>/g)].map((m) => [m[1], m[2], m[3] ?? ""]);
    expect(steps).toEqual([["1", "Sign in", ""], ["2", "Workspaces", ""], ["3", "Accounts", "optional"], ["4", "Dock tabs", "optional"]]);
    // No hotkeys step: the lede says the new-task key.
    expect(html).not.toContain('id="h-keys"');
    expect(html.slice(html.indexOf('class="lede"'), html.indexOf("</p>", html.indexOf('class="lede"')))).toContain('id="keys-line"');
    // The same dialog as Settings': the runner's lines under Details, and Try again.
    for (const part of ['class="login-details', 'class="mono muted login-lines"', 'login-retry']) expect(html).toContain(part);
    expect(js).toContain("signIn({ google: true })");
    const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
    // Done, and Sign in, which shows only while the agent needs it.
    expect(main.match(/<button[^>]*class="primary[^>]*>/g)).toEqual(['<button id="done" class="primary" type="button">']);
    // While the agent isn't signed in, Sign in is the primary one instead (welcome.js).
    expect(js).toContain('button.classList.toggle("primary", Boolean(step.action));');
    expect(js).toContain('$("done").classList.toggle("primary", !step.action);');
    expect(main).toContain('<button id="done" class="primary" type="button">Done</button>');
    expect(html).toContain('<dialog id="login" class="login glass-float"');
  });

  test("Done takes the mark away; the folder picker is the shell's, only where the window has one", () => {
    expect(js).toContain('post("/api/welcome/done", {})');
    expect(js).toContain("window.cleatWelcome?.pickFolder");
    expect(js).toContain('$("pick-folder").hidden = typeof picker !== "function";');
  });
});

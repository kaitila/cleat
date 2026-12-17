// The first-run window's runner half (D0079): the mark a new config leaves, GET /api/welcome (whether
// the dock opens into the first run, and the folders it suggests), POST /api/welcome/done and the /welcome page.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentsResponse, AgentStatus, WelcomeResponse } from "../../src/shared/protocol";
import type { AgentStatusSource } from "../../src/runner/agent-status";
import { loadConfig } from "../../src/runner/config";
import { startServer, type Runner } from "../../src/runner/server";
import { FIRST_RUN_FILE, isFirstRun, welcomeOf } from "../../src/runner/welcome";

const dirs: string[] = [];
const runners: Runner[] = [];
afterAll(async () => {
  for (const r of runners) await r.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "cleat-welcome-"));
  dirs.push(dir);
  return dir;
}

const status = (agent: "claude" | "codex", over: Partial<AgentStatus> = {}): AgentStatus => ({ agent, installed: true, version: "1.0", loggedIn: true, login: "in", reason: null, detail: "", fix: "", ...over });
const agents = (...list: AgentStatus[]): AgentsResponse => ({ agents: list, checkedAt: "2026-12-15T00:00:00.000Z" });

describe("welcomeOf", () => {
  test("opens for a new config, or while the default agent isn't installed and logged in; else not", () => {
    const both = agents(status("claude"), status("codex", { loggedIn: false }));
    expect(welcomeOf(false, "claude", both, [], [], "/h")).toMatchObject({ firstRun: false, agent: "claude", loggedIn: true, open: false });
    expect(welcomeOf(true, "claude", both, [], [], "/h")).toMatchObject({ open: true });
    // The default agent is the one that counts: Codex here.
    expect(welcomeOf(false, "codex", both, [], [], "/h")).toMatchObject({ loggedIn: false, open: true });
    expect(welcomeOf(false, "claude", agents(status("claude", { installed: false, loggedIn: false })), [], [], "/h")).toMatchObject({ loggedIn: false, open: true });
    // No status to go by: nothing is opened for it.
    // A login that couldn't be checked isn't signed out (D0073): the island isn't opened for it.
    expect(welcomeOf(false, "claude", agents(status("claude", { loggedIn: false, login: "unknown", reason: "timed out" })), [], [], "/h")).toMatchObject({ loggedIn: false, open: false });
    expect(welcomeOf(false, "claude", null, [], [], "/h")).toMatchObject({ loggedIn: true, open: false });
  });

  test("suggests the folders that are not workspaces already", () => {
    expect(welcomeOf(false, "claude", null, ["/h/a", "/h/b", "/h/c"], ["/h/b/"], "/h").suggestions).toEqual(["/h/a", "/h/c"]);
  });
});

describe("the first run's mark", () => {
  test("a config the runner writes itself is new: marked; one already there is not", () => {
    const dir = temp();
    const env = { CLEAT_CONFIG: join(dir, "config.json"), CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0" };
    loadConfig(env);
    expect(existsSync(join(dir, "data", FIRST_RUN_FILE))).toBe(true);

    const other = temp();
    writeFileSync(join(other, "config.json"), JSON.stringify({ workspaces: [] }));
    loadConfig({ CLEAT_CONFIG: join(other, "config.json"), CLEAT_DATA_DIR: join(other, "data"), CLEAT_PORT: "0" });
    expect(isFirstRun(join(other, "data"))).toBe(false);
  });
});

describe("GET /api/welcome and POST /api/welcome/done", () => {
  function runner(loggedIn: boolean) {
    const dir = temp();
    const home = join(dir, "home");
    for (const p of ["app/.git", "work/.git", "notes"]) mkdirSync(join(home, p), { recursive: true });
    const env = { CLEAT_CONFIG: join(dir, "config.json"), CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0", CLEAT_FAKE_AGENT: "1" };
    // A new config: the runner writes it, with the mark; then a workspace is added as setup would.
    loadConfig(env);
    writeFileSync(env.CLEAT_CONFIG, JSON.stringify({ workspaces: [{ name: "work", path: join(home, "work") }] }));
    const statusSource: AgentStatusSource = async () => agents(status("claude", { loggedIn }), status("codex"));
    const r = startServer(loadConfig(env), undefined, undefined, undefined, undefined, statusSource, {}, {}, home);
    runners.push(r);
    const post = (path: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) => fetch(r.url + path, { method: "POST", headers, body: JSON.stringify(body) });
    return { r, home, dataDir: env.CLEAT_DATA_DIR, post };
  }

  test("a new config opens the window, with the project folders under home that aren't workspaces; Done takes the mark away", async () => {
    const { r, home, dataDir, post } = runner(true);
    const first = (await (await fetch(`${r.url}/api/welcome`)).json()) as WelcomeResponse;
    expect(first).toEqual({ firstRun: true, agent: "claude", loggedIn: true, open: true, home, suggestions: [join(home, "app")] });

    const done = await post("/api/welcome/done", {});
    expect(done.status).toBe(200);
    expect(((await done.json()) as WelcomeResponse).firstRun).toBe(false);
    expect(isFirstRun(dataDir)).toBe(false);
    expect(((await (await fetch(`${r.url}/api/welcome`)).json()) as WelcomeResponse).open).toBe(false);
  });

  test("done or not, the window opens while the agent isn't logged in", async () => {
    const { r, post } = runner(false);
    await post("/api/welcome/done", {});
    expect((await (await fetch(`${r.url}/api/welcome`)).json()) as WelcomeResponse).toMatchObject({ firstRun: false, loggedIn: false, open: true });
  });

  test("Done needs a JSON object, and passes the port's guard like every route", async () => {
    const { r, dataDir, post } = runner(true);
    expect((await post("/api/welcome/done", [])).status).toBe(400);
    expect((await post("/api/welcome/done", {}, { "content-type": "text/plain" })).status).toBe(403);
    expect((await fetch(`${r.url}/api/welcome/done`, { method: "POST", headers: { "content-type": "application/json", origin: "https://example.com" }, body: "{}" })).status).toBe(403);
    expect(isFirstRun(dataDir)).toBe(true);
  });

  test("/welcome is the dock's page, which opens into the first run there (D0085)", async () => {
    const { r } = runner(true);
    const page = await fetch(`${r.url}/welcome`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<script type="module" src="/assets/dock.js"></script>');
  });
});

// GET /api/agents (each agent as doctor checks it) and the resolved agent of GET /api/workspaces.
// A login is "in" or "out" only when the agent's command said so; a check that failed is "unknown" (D0073).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentsResponse, WorkspacesResponse } from "../../src/shared/protocol";
import { claudeStatus, codexStatus, type CommandRun, KEYCHAIN_PROBE, machineStatus, runCommand, STATUS_TTL_MS, type Run } from "../../src/runner/agent-status";
import { loadConfig } from "../../src/runner/config";
import { startServer, type Runner } from "../../src/runner/server";
import { connect, settled, testRunner, type TestRunner } from "./helpers";

const runners: TestRunner[] = [];
const dirs: string[] = [];
afterAll(async () => {
  for (const r of runners) await r.stop();
  for (const r of runners) rmSync(r.dir, { recursive: true, force: true });
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

type Answer = Partial<Omit<CommandRun, "cmd">> | string | null;

/**
 * A Run that answers from a table by the command's words, and counts its calls. A string is what the
 * command printed (exit 0); null, a command that isn't there; an object, the run itself.
 */
function table(answers: Record<string, Answer>) {
  const calls: string[] = [];
  const run: Run = async (cmd) => {
    const key = cmd.join(" ");
    calls.push(key);
    const a = answers[key];
    const base: CommandRun = { cmd, code: 0, stdout: "", stderr: "", ms: 5, timedOut: false, error: null };
    if (a === undefined || a === null) return { ...base, code: null, error: "not found" };
    if (typeof a === "string") return { ...base, stdout: a };
    return { ...base, ...a };
  };
  return { run, calls };
}

const LOGGED_OUT = '{\n  "loggedIn": false,\n  "authMethod": "none"\n}\n';
const KEYCHAIN = KEYCHAIN_PROBE.join(" ");

describe("an agent's status, as doctor checks it", () => {
  test("Claude Code: installed and logged in, installed and not, or missing", async () => {
    const ok = table({ "claude --version": "2.1.0 (Claude Code)", "claude auth status": '{"loggedIn": true, "authMethod": "claude.ai"}' });
    expect(await claudeStatus({ run: ok.run, platform: "linux" })).toEqual({ agent: "claude", installed: true, version: "2.1.0 (Claude Code)", loggedIn: true, login: "in", reason: null, detail: "2.1.0 (Claude Code), signed in", fix: "" });
    const max = table({ "claude --version": "2.1.0 (Claude Code)", "claude auth status": '{"loggedIn": true, "subscriptionType": "max"}' });
    expect(await claudeStatus({ run: max.run, platform: "linux" })).toMatchObject({ loggedIn: true, plan: "Claude Max" });
    // Claude Code exits 1 when it isn't logged in: the JSON says so, and that is a definite "out".
    const out = table({ "claude --version": "2.1.0 (Claude Code)", "claude auth status": { code: 1, stdout: LOGGED_OUT } });
    expect(await claudeStatus({ run: out.run, platform: "linux" })).toMatchObject({ installed: true, loggedIn: false, login: "out", reason: null, fix: "Press Sign in (or, in a terminal: cleat login)." });
    const out0 = table({ "claude --version": "2.1.0 (Claude Code)", "claude auth status": '{"loggedIn": false}' });
    expect(await claudeStatus({ run: out0.run, platform: "linux" })).toMatchObject({ login: "out", detail: "2.1.0 (Claude Code), not signed in" });
    // The Agent SDK's own Claude Code, when it is there: the same checks, asked of it.
    const sdk = table({ "/sdk/claude --version": "2.1.322 (Claude Code)", "/sdk/claude auth status": '{"loggedIn": true}' });
    expect(await claudeStatus({ run: sdk.run, platform: "linux" }, "/sdk/claude")).toMatchObject({ installed: true, version: "2.1.322 (Claude Code)", loggedIn: true });
    const none = table({});
    expect(await claudeStatus({ run: none.run, platform: "linux" })).toMatchObject({ installed: false, version: null, loggedIn: false });
    // Not installed: the login isn't asked.
    expect(none.calls).toEqual(["claude --version"]);
  });

  test("a timeout is \"couldn't check\", not \"not logged in\"", async () => {
    const t = table({ "claude --version": "2.1.0 (Claude Code)", "claude auth status": { code: null, timedOut: true, ms: 10_000 } });
    const status = await claudeStatus({ run: t.run, platform: "linux" });
    expect(status).toMatchObject({ installed: true, loggedIn: false, login: "unknown", fix: "Try: cleat restart" });
    expect(status.reason).toBe("claude auth status timed out after 10 s");
    expect(status.detail).toBe("2.1.0 (Claude Code), couldn't check the sign-in: claude auth status timed out after 10 s");
  });

  test("a non-zero exit with stderr and no answer is \"couldn't check\", with the reason", async () => {
    const t = table({ "claude --version": "2.1.0 (Claude Code)", "claude auth status": { code: 2, stderr: "keychain: errSecInteractionNotAllowed\nmore" } });
    const status = await claudeStatus({ run: t.run, platform: "linux" });
    expect(status).toMatchObject({ login: "unknown", loggedIn: false });
    expect(status.reason).toBe("claude auth status exited with code 2: keychain: errSecInteractionNotAllowed");
    // A command that would not start at all.
    const gone = table({ "claude --version": "2.1.0 (Claude Code)", "claude auth status": { code: null, error: "EMFILE" } });
    expect((await claudeStatus({ run: gone.run, platform: "linux" })).reason).toBe("claude auth status could not start (EMFILE)");
  });

  test("on macOS, \"not logged in\" stands only when the keychain can be reached", async () => {
    const answers = { "claude --version": "2.1.0 (Claude Code)", "claude auth status": { code: 1, stdout: LOGGED_OUT } };
    const reachable = table({ ...answers, [KEYCHAIN]: '    "/Users/x/Library/Keychains/login.keychain-db"' });
    expect(await claudeStatus({ run: reachable.run, platform: "darwin" })).toMatchObject({ login: "out" });
    expect(reachable.calls).toContain(KEYCHAIN);
    // What a runner left from an earlier login session sees: every keychain call fails with errSecParam.
    const gone = table({ ...answers, [KEYCHAIN]: { code: 1, stderr: "security: SecKeychainCopySearchList: One or more parameters passed to a function were not valid.\n" } });
    const status = await claudeStatus({ run: gone.run, platform: "darwin" });
    expect(status).toMatchObject({ login: "unknown", loggedIn: false, fix: "Try: cleat restart" });
    expect(status.reason).toContain("the macOS keychain can't be reached from here (security list-keychains exited with code 1: security: SecKeychainCopySearchList");
    // Elsewhere, and for a login that is there, the keychain isn't asked.
    const linux = table(answers);
    await claudeStatus({ run: linux.run, platform: "linux" });
    expect(linux.calls).not.toContain(KEYCHAIN);
  });

  test("a --version that times out is \"couldn't check\", not \"not installed\"", async () => {
    const t = table({ "claude --version": { code: null, timedOut: true, ms: 10_000 } });
    expect(await claudeStatus({ run: t.run, platform: "linux" })).toMatchObject({ installed: true, version: null, login: "unknown", fix: "Try: cleat restart" });
  });

  test("Codex: the SDK's binary, its version and its login", async () => {
    const ok = table({ "/x/codex --version": "codex-cli 0.169.0", "/x/codex login status": { stderr: "Logged in using ChatGPT\n" } });
    expect(await codexStatus({ run: ok.run, platform: "linux" }, "/x/codex")).toEqual({ agent: "codex", installed: true, version: "codex-cli 0.169.0", loggedIn: true, login: "in", reason: null, detail: "codex-cli 0.169.0, signed in using ChatGPT", fix: "", plan: "ChatGPT" });
    // `codex login status` exits 1 and says so on stderr when it isn't logged in: a definite "out".
    const out = table({ "/x/codex --version": "codex-cli 0.169.0", "/x/codex login status": { code: 1, stderr: "Not logged in\n" } });
    expect(await codexStatus({ run: out.run, platform: "linux" }, "/x/codex")).toMatchObject({ installed: true, loggedIn: false, login: "out", fix: "Press Sign in (or, in a terminal: cleat login codex)." });
    const broken = table({ "/x/codex --version": "codex-cli 0.169.0", "/x/codex login status": { code: 1, stderr: "Error: failed to read auth: permission denied\n" } });
    expect(await codexStatus({ run: broken.run, platform: "linux" }, "/x/codex")).toMatchObject({ login: "unknown", reason: "codex login status exited with code 1: Error: failed to read auth: permission denied" });
    const none = table({});
    expect(await codexStatus({ run: none.run, platform: "linux" }, null)).toMatchObject({ installed: false, loggedIn: false });
    expect(none.calls).toEqual([]);
  });

  test("the answer is kept for STATUS_TTL_MS, then asked again", async () => {
    const t = table({ "claude --version": "2.1.0", "claude auth status": '{"loggedIn": true}' });
    let now = 1_000_000;
    const status = machineStatus({ run: t.run, codex: () => null, now: () => now, claude: () => null, platform: "linux", log: () => {} });
    const first = await status();
    expect(first.agents.map((a) => a.agent)).toEqual(["claude", "codex"]);
    await status();
    expect(t.calls.length).toBe(2);
    now += STATUS_TTL_MS;
    await status();
    expect(t.calls.length).toBe(4);
  });

  test("a check that failed is not kept: the next request asks again, and each failure is logged", async () => {
    const t = table({ "claude --version": "2.1.0", "claude auth status": { code: null, timedOut: true, ms: 10_002, stderr: "slow\nslower\nslowest\nmore" } });
    const lines: string[] = [];
    const status = machineStatus({ run: t.run, codex: () => null, now: () => 1_000_000, claude: () => null, platform: "linux", log: (l) => lines.push(l) });
    expect((await status()).agents[0]!.login).toBe("unknown");
    await status();
    expect(t.calls).toEqual(["claude --version", "claude auth status", "claude --version", "claude auth status"]);
    expect(lines[0]).toBe("status check failed: claude auth status: exit none, 10002 ms, timedOut true, stderr: slow | slower | slowest");
    expect(lines.length).toBe(2);
  });

  test("runCommand says what happened: the exit code and stderr, a timeout, a command that isn't there", async () => {
    const run = runCommand(300);
    const failed = await run(["/bin/sh", "-c", "echo oops >&2; exit 3"]);
    expect([failed.code, failed.stderr.trim(), failed.timedOut, failed.error]).toEqual([3, "oops", false, null]);
    // `; true` keeps sh from exec'ing sleep: sleep is a child that holds the pipes after sh is killed.
    const slow = await run(["/bin/sh", "-c", "sleep 5; true"]);
    expect([slow.code, slow.timedOut]).toEqual([null, true]);
    expect(slow.ms).toBeLessThan(3000);
    const missing = await run(["/no/such/binary"]);
    expect(missing.code).toBeNull();
    expect(missing.error).not.toBeNull();
  });
});

describe("the routes", () => {
  test("GET /api/agents answers both agents; with the fake agent no command runs", async () => {
    const r = testRunner();
    runners.push(r);
    const res = await r.get("/api/agents");
    expect(res.status).toBe(200);
    const body = (await res.json()) as AgentsResponse;
    expect(body.agents.map((a) => [a.agent, a.installed, a.loggedIn, a.login])).toEqual([["claude", true, true, "in"], ["codex", true, true, "in"]]);
    expect(Number.isNaN(Date.parse(body.checkedAt))).toBe(false);
  });

  test("GET /api/agents passes the same Host and Origin check as every route", async () => {
    const r = testRunner();
    runners.push(r);
    expect((await fetch(`${r.url}/api/agents`, { headers: { origin: "https://example.com" } })).status).toBe(403);
  });

  test("GET /api/workspaces gives each workspace the agent a new session there runs on", async () => {
    const r = testRunner({ agent: "codex", workAgent: "claude" });
    runners.push(r);
    const { workspaces } = (await (await r.get("/api/workspaces")).json()) as WorkspacesResponse;
    expect(workspaces.map((w) => [w.name, w.agent])).toEqual([["work", "claude"], ["gone", "codex"]]);
  });

  test("a session starts and runs when the login check failed: only the agent itself says it can't run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cleat-status-"));
    dirs.push(dir);
    mkdirSync(join(dir, "work"));
    const env = { CLEAT_CONFIG: join(dir, "config.json"), CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0", CLEAT_FAKE_AGENT: "1" };
    writeFileSync(env.CLEAT_CONFIG, JSON.stringify({ workspaces: [{ name: "work", path: join(dir, "work") }] }));
    const config = loadConfig(env);
    const failing = machineStatus({ run: table({ "claude --version": "2.1.0", "claude auth status": { code: null, timedOut: true, ms: 10_000 } }).run, codex: () => null, claude: () => null, platform: "linux", log: () => {} });
    const runner: Runner = startServer(config, undefined, undefined, undefined, undefined, failing);
    try {
      const agents = (await (await fetch(`${runner.url}/api/agents`)).json()) as AgentsResponse;
      expect(agents.agents[0]).toMatchObject({ agent: "claude", login: "unknown" });
      const socket = await connect(runner);
      const res = await fetch(`${runner.url}/api/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspace: "work", prompt: "hi" }) });
      expect(res.status).toBe(201);
      const { session } = (await res.json()) as { session: { id: string } };
      const done = await settled(socket, session.id);
      expect(done.type === "session" && done.session.status).toBe("idle");
      socket.close();
    } finally {
      await runner.stop();
    }
  });
});

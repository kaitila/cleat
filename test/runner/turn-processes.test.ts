// The turns' processes (src/runner/turn-processes.ts, D0124): which a runner started again adopts, what
// the store does with an adopted turn, the pid the spawn reports, and the transcript keys a turn reports.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { followTurn, spawnTold } from "../../src/runner/agent-claude";
import { RESTARTED, Store } from "../../src/runner/store";
import { CLAUDE_COMMAND, TurnProcesses, claudeAlive } from "../../src/runner/turn-processes";

const dataDir = () => mkdtempSync(join(tmpdir(), "cleat-processes-"));

describe("TurnProcesses", () => {
  test("adopts the turns whose process still runs, and forgets the rest", () => {
    const dir = dataDir();
    writeFileSync(join(dir, "turn-processes.json"), JSON.stringify({ a: { pid: 11, startedAt: "x" }, b: { pid: 12, startedAt: "x" }, c: { pid: -1, startedAt: "x" } }));
    const alive = new Set([11]);
    const p = new TurnProcesses(dir, (pid) => alive.has(pid));
    expect(p.adoptedIds()).toEqual(["a"]);
    expect(p.stillRunning("a")).toBe(true);
    expect(p.stillRunning("b")).toBe(false);
    expect(Object.keys(JSON.parse(readFileSync(join(dir, "turn-processes.json"), "utf8")))).toEqual(["a"]);
    alive.delete(11);
    expect(p.stillRunning("a")).toBe(false);
    expect(p.adoptedIds()).toEqual([]);
    expect(JSON.parse(readFileSync(join(dir, "turn-processes.json"), "utf8"))).toEqual({});
  });

  test("keeps each turn's pid on disk while it runs; a new turn of an adopted session is its own", () => {
    const dir = dataDir();
    const p = new TurnProcesses(dir, () => true);
    p.started("s", 42);
    expect(JSON.parse(readFileSync(join(dir, "turn-processes.json"), "utf8")).s.pid).toBe(42);
    expect(new TurnProcesses(dir, () => true).adoptedIds()).toEqual(["s"]);
    p.ended("s");
    expect(JSON.parse(readFileSync(join(dir, "turn-processes.json"), "utf8"))).toEqual({});
  });

  test("only a live process whose command is Claude Code's counts", () => {
    expect(CLAUDE_COMMAND.test("/x/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude --output-format stream-json")).toBe(true);
    expect(CLAUDE_COMMAND.test("C:\\x\\claude.exe --verbose")).toBe(true);
    expect(CLAUDE_COMMAND.test("/usr/bin/sleep 60")).toBe(false);
    expect(CLAUDE_COMMAND.test("bun /x/claude-agent-sdk/cli.js")).toBe(false);
    expect(claudeAlive(process.pid)).toBe(false);
    expect(claudeAlive(2 ** 22 + 12345)).toBe(false);
  });
});

describe("the store's recovery", () => {
  const at = new Date().toISOString();
  const running = (id: string) => ({ id, claudeSessionId: "c", workspace: "w", cwd: "/w", title: "t", source: "cleat" as const, status: "running" as const, createdAt: at, updatedAt: at, lastSeq: 0, agents: [{ id: "a1", description: "Research" }] });

  test("an adopted turn stays running with its agents; an approval it left open is denied", () => {
    const dir = dataDir();
    const before = new Store(dir);
    before.create(running("s"));
    before.append("s", { kind: "approval_request", approvalId: "ap", toolName: "Bash", input: {} });
    before.update("s", { status: "waiting_approval" });
    const after = new Store(dir, (id) => id === "s");
    expect(after.get("s")).toMatchObject({ status: "running", agents: [{ id: "a1", description: "Research" }] });
    expect(after.events("s").map((e) => e.kind)).toEqual(["approval_request", "approval_resolved"]);
  });

  test("any other running turn failed, its agents cut off, as before", () => {
    const dir = dataDir();
    new Store(dir).create(running("s"));
    const after = new Store(dir, () => false);
    expect(after.get("s")!.status).toBe("error");
    expect(after.events("s").map((e) => (e.kind === "error" ? e.message : e.kind))).toEqual(["task_ended", RESTARTED]);
  });
});

test("spawnTold starts the process as the SDK does, and tells its pid and stderr", async () => {
  const pids: number[] = [];
  let stderr = "";
  const child = spawnTold((pid) => pids.push(pid), (d) => (stderr += d))({ command: "sh", args: ["-c", "echo oops >&2; cat"], cwd: tmpdir(), env: { PATH: process.env.PATH }, signal: new AbortController().signal });
  child.stdin.end("hi");
  let out = "";
  child.stdout.on("data", (d: Buffer) => (out += String(d)));
  await new Promise((r) => child.once("exit", r));
  expect(pids).toHaveLength(1);
  expect(pids[0]).toBeGreaterThan(0);
  expect(out).toBe("hi");
  expect(stderr).toBe("oops\n");
});

test("followTurn reports each message of the conversation it stored, after its events; never a subagent's", async () => {
  const msg = (m: Record<string, unknown>) => ({ parent_tool_use_id: null, session_id: "s1", ...m }) as unknown as SDKMessage;
  async function* messages(): AsyncGenerator<SDKMessage> {
    yield msg({ type: "user", isReplay: true, uuid: "p1", message: { role: "user", content: "go" } });
    yield msg({ type: "assistant", uuid: "u1", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] } });
    yield msg({ type: "assistant", uuid: "u2", parent_tool_use_id: "t1", message: { content: [{ type: "text", text: "sub" }] } });
    yield msg({ type: "assistant", uuid: "u3", message: { content: [{ type: "thinking", thinking: "" }] } });
    yield msg({ type: "user", uuid: "u4", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } });
    yield msg({ type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0, duration_ms: 1 });
  }
  const out: { type: string; key?: string; event?: { kind: string } }[] = [];
  for await (const o of followTurn(messages(), { sent: new Set(["p1"]) })) out.push(o as (typeof out)[number]);
  expect(out.filter((o) => o.type !== "session_id").map((o) => (o.type === "event" ? o.event!.kind : o.type === "written" ? `written ${o.key}` : o.type))).toEqual([
    "taken",
    "written p1",
    "tool_use",
    "written u1",
    "tool_result",
    "written u4",
    "result",
  ]);
});

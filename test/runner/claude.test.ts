// The real driver's options and its reduction of SDK messages, checked without starting Claude Code.
import { describe, expect, test } from "bun:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ApprovalAsk } from "../../src/runner/agent";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DENIED, HAND_OFF, MAX_AGENT_DESCRIPTION, MAX_DENIED_INPUT, MAX_TOOL_RESULT, TaskWatch, backgroundAgents, chromeByDefault, followTurn, claudeOptions, mcpSettled, reduce, turnPrompt } from "../../src/runner/agent-claude";

const input = { agent: "claude" as const, prompt: "hi", cwd: "/tmp/work", resume: null, permissionMode: "auto" as const, signal: new AbortController().signal, approve: async () => "deny" as const };
/** Only the fields reduce() reads: the SDK's message types carry many more. */
const msg = (m: Record<string, unknown>) => ({ parent_tool_use_id: null, session_id: "s1", ...m }) as unknown as SDKMessage;

describe("Claude in Chrome", () => {
  const home = (config?: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), "cleat-chrome-"));
    if (config !== undefined) writeFileSync(join(dir, ".claude.json"), typeof config === "string" ? config : JSON.stringify(config));
    return dir;
  };

  test("is on only when Claude Code's own Enabled by default setting is", () => {
    expect(chromeByDefault({}, home({ claudeInChromeDefaultEnabled: true }))).toBe(true);
    expect(chromeByDefault({}, home({ claudeInChromeDefaultEnabled: false }))).toBe(false);
    expect(chromeByDefault({}, home({}))).toBe(false);
    expect(chromeByDefault({}, home())).toBe(false);
    expect(chromeByDefault({}, home("not json"))).toBe(false);
  });

  test("reads CLAUDE_CONFIG_DIR's config when it is set", () => {
    const dir = home({ claudeInChromeDefaultEnabled: true });
    expect(chromeByDefault({ CLAUDE_CONFIG_DIR: dir }, home())).toBe(true);
  });

  test("passes --chrome to Claude Code when on, and nothing when off", () => {
    expect(claudeOptions(input, new AbortController(), () => {}, true).extraArgs).toEqual({ "replay-user-messages": null, chrome: null });
    expect(claudeOptions(input, new AbortController(), () => {}, false).extraArgs).toEqual({ "replay-user-messages": null });
  });
});

describe("claudeOptions", () => {
  test("passes the session's permission mode, auto or default, and nothing that skips the person", () => {
    for (const permissionMode of ["auto", "default"] as const) {
      const options = claudeOptions({ ...input, permissionMode }, new AbortController(), () => {});
      expect(options.permissionMode).toBe(permissionMode);
      expect("allowDangerouslySkipPermissions" in options).toBe(false);
      expect("permissionPromptToolName" in options).toBe(false);
      expect(typeof options.canUseTool).toBe("function");
    }
  });

  test("runs in the workspace with the workspace's own settings and partial messages", () => {
    const options = claudeOptions(input, new AbortController(), () => {});
    expect(options.cwd).toBe("/tmp/work");
    expect(options.permissionMode).toBe("auto");
    expect(options.includePartialMessages).toBe(true);
    // Not narrowed: left out, the SDK loads user, project and local settings.
    expect("settingSources" in options).toBe(false);
    expect("allowedTools" in options).toBe(false);
    expect("allowDangerouslySkipPermissions" in options).toBe(false);
    expect("resume" in options).toBe(false);
    expect(claudeOptions({ ...input, resume: "abc" }, new AbortController(), () => {}).resume).toBe("abc");
  });

  test("canUseTool asks the person and answers only what they decided", async () => {
    const asked: { ask: ApprovalAsk; signal?: AbortSignal }[] = [];
    let decision: "allow" | "deny" = "allow";
    const { canUseTool } = claudeOptions({ ...input, approve: async (ask, signal) => (asked.push({ ask, signal }), decision) }, new AbortController(), () => {});
    type CallOptions = Parameters<NonNullable<typeof canUseTool>>[2];
    const signal = new AbortController().signal;
    const toolInput = { command: "rm -rf /" };
    const allowed = await canUseTool!("Bash", toolInput, { signal, toolUseID: "t1", requestId: "r1", decisionReason: "not in the allow list", suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] } as CallOptions);
    // The input goes back unchanged, and nothing is ever allowed for later calls.
    expect(allowed).toEqual({ behavior: "allow", updatedInput: toolInput });
    expect("updatedPermissions" in allowed!).toBe(false);
    expect(asked).toEqual([{ ask: { toolUseId: "t1", toolName: "Bash", input: toolInput, reason: "not in the allow list" }, signal }]);
    decision = "deny";
    const denied = await canUseTool!("Write", { file_path: "/x" }, { signal, toolUseID: "t2", requestId: "r2" } as CallOptions);
    expect(denied).toEqual({ behavior: "deny", message: DENIED });
    expect(DENIED).toBe("The user denied this tool call.");
    expect(asked[1]!.ask).toEqual({ toolUseId: "t2", toolName: "Write", input: { file_path: "/x" } });
  });
});

describe("reduce", () => {
  test("init and status report the permission mode in effect", () => {
    expect(reduce(msg({ type: "system", subtype: "init", permissionMode: "default", tools: [] }))).toEqual([{ type: "permission_mode", mode: "default" }]);
    expect(reduce(msg({ type: "system", subtype: "init", permissionMode: "auto", tools: [] }))).toEqual([{ type: "permission_mode", mode: "auto" }]);
    expect(reduce(msg({ type: "system", subtype: "status", status: null, permissionMode: "auto" }))).toEqual([{ type: "permission_mode", mode: "auto" }]);
    expect(reduce(msg({ type: "system", subtype: "status", status: "requesting" }))).toEqual([]);
  });

  test("a call denied without asking becomes auto_denied, with the input's summary from its tool_use", () => {
    const inputs = new Map<string, unknown>();
    reduce(msg({ type: "assistant", message: { content: [{ type: "tool_use", id: "t9", name: "Bash", input: { command: "rm -rf\n/tmp/x" } }] } }), inputs);
    const denied = (m: Record<string, unknown>) => reduce(msg({ type: "system", subtype: "permission_denied", uuid: "u", ...m }), inputs);
    expect(denied({ tool_name: "Bash", tool_use_id: "t9", decision_reason_type: "classifier", decision_reason: "deletes outside the workspace", message: "Denied by auto mode" })).toEqual([
      { type: "event", event: { kind: "auto_denied", toolUseId: "t9", toolName: "Bash", input: "rm -rf /tmp/x", reason: "deletes outside the workspace" } },
    ]);
    // An unknown call has no summary; without a decision_reason the model's message is the reason.
    expect(denied({ tool_name: "Write", tool_use_id: "t10", message: "Denied by auto mode" })).toEqual([
      { type: "event", event: { kind: "auto_denied", toolUseId: "t10", toolName: "Write", reason: "Denied by auto mode" } },
    ]);
    inputs.set("t11", { command: "x".repeat(MAX_DENIED_INPUT * 2) });
    const long = denied({ tool_name: "Bash", tool_use_id: "t11", message: "no" })[0] as { event: { input: string } };
    expect(long.event.input.length).toBe(MAX_DENIED_INPUT);
  });

  test("other system messages are dropped", () => {
    expect(reduce(msg({ type: "system", subtype: "compact_boundary" }))).toEqual([]);
  });

  test("a text delta becomes a delta; other stream events are dropped", () => {
    expect(reduce(msg({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "po" } } }))).toEqual([{ type: "delta", text: "po" }]);
    expect(reduce(msg({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hm" } } }))).toEqual([]);
    expect(reduce(msg({ type: "stream_event", event: { type: "message_stop" } }))).toEqual([]);
  });

  test("an assistant message becomes assistant_text and tool_use events, without its thinking", () => {
    const out = reduce(
      msg({
        type: "assistant",
        message: { content: [{ type: "thinking", thinking: "hm" }, { type: "text", text: "Looking." }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] },
      }),
    );
    expect(out).toEqual([
      { type: "event", event: { kind: "assistant_text", text: "Looking." } },
      { type: "event", event: { kind: "tool_use", toolUseId: "t1", name: "Bash", input: { command: "ls" } } },
    ]);
  });

  test("a tool_result is joined to one string and cut to 20,000 characters", () => {
    expect(MAX_TOOL_RESULT).toBe(20_000);
    const out = reduce(
      msg({
        type: "user",
        message: {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "t1", content: "x".repeat(30_000) },
            { type: "tool_result", tool_use_id: "t2", is_error: true, content: [{ type: "text", text: "a" }, { type: "image", source: {} }, { type: "text", text: "b" }] },
            { type: "tool_result", tool_use_id: "t3" },
          ],
        },
      }),
    );
    expect(out).toEqual([
      { type: "event", event: { kind: "tool_result", toolUseId: "t1", content: "x".repeat(20_000), isError: false } },
      { type: "event", event: { kind: "tool_result", toolUseId: "t2", content: "a\n[image]\nb", isError: true } },
      { type: "event", event: { kind: "tool_result", toolUseId: "t3", content: "", isError: false } },
    ]);
    expect(reduce(msg({ type: "user", message: { role: "user", content: "plain text" } }))).toEqual([]);
  });

  test("a result becomes a result event: ok for success, not ok for an error", () => {
    expect(reduce(msg({ type: "result", subtype: "success", is_error: false, result: "pong", total_cost_usd: 0.01, duration_ms: 1200 }))).toEqual([
      { type: "event", event: { kind: "result", ok: true, text: "pong", costUsd: 0.01, durationMs: 1200 } },
    ]);
    expect(reduce(msg({ type: "result", subtype: "success", is_error: true, result: "Invalid API key", total_cost_usd: 0, duration_ms: 5 }))).toEqual([
      { type: "event", event: { kind: "result", ok: false, text: "Invalid API key", costUsd: 0, durationMs: 5 } },
    ]);
    expect(reduce(msg({ type: "result", subtype: "error_max_turns", is_error: true, errors: ["too many"], total_cost_usd: 0.5, duration_ms: 9 }))).toEqual([
      { type: "event", event: { kind: "result", ok: false, text: "error_max_turns: too many", costUsd: 0.5, durationMs: 9 } },
    ]);
  });

  test("a subagent's messages and system messages are left out", () => {
    expect(reduce(msg({ type: "assistant", parent_tool_use_id: "t9", message: { content: [{ type: "text", text: "sub" }] } }))).toEqual([]);
    expect(reduce(msg({ type: "stream_event", parent_tool_use_id: "t9", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "sub" } } }))).toEqual([]);
    expect(reduce(msg({ type: "system", subtype: "init" }))).toEqual([]);
  });
});

describe("mcpSettled", () => {
  const server = (name: string, status: "connected" | "failed" | "needs-auth" | "pending" | "disabled") => ({ name, status });

  test("waits while a server is still connecting, and ends once none is", async () => {
    const answers = [[server("a", "pending"), server("b", "connected")], [server("a", "pending")], [server("a", "connected"), server("b", "needs-auth")]];
    let calls = 0;
    await mcpSettled(async () => answers[Math.min(calls++, answers.length - 1)]!, { pollMs: 1, listMs: 0 });
    expect(calls).toBe(3);
  });

  test("an empty list before Claude Code has read its MCP config is not settled (D0058)", async () => {
    // Measured: the first answers are [] for ~0.3–0.5 s, then the claude.ai connectors appear pending.
    const answers = [[], [], [server("gamma", "pending")], [server("gamma", "connected")]];
    let calls = 0;
    await mcpSettled(async () => answers[Math.min(calls++, answers.length - 1)]!, { pollMs: 1, listMs: 30 });
    expect(calls).toBeGreaterThanOrEqual(4);
  });

  test("a list of only the workspace's own servers, all connected, is not settled before listMs (D0075)", async () => {
    // Measured: a fast local server (the repo's .mcp.json) is listed connected ~0.2 s before the
    // claude.ai connectors are listed at all; taking that as settled sent the prompt without them.
    const local = server("foreman", "connected");
    const start = Date.now();
    let calls = 0;
    const answers = [[local], [local], [local, server("gamma", "pending")], [local, server("gamma", "connected")]];
    const status = async () => {
      const at = Date.now() - start;
      calls++;
      return answers[at < 40 ? 0 : at < 80 ? 2 : 3]!;
    };
    await mcpSettled(status, { pollMs: 5, listMs: 60 });
    expect(Date.now() - start).toBeGreaterThanOrEqual(75);
    expect(calls).toBeGreaterThan(2);
  });

  test("a list that settles before listMs is still settled once listMs has passed", async () => {
    const start = Date.now();
    await mcpSettled(async () => [server("a", "connected")], { capMs: 5000, pollMs: 5, listMs: 60 });
    const took = Date.now() - start;
    expect(took).toBeGreaterThanOrEqual(55);
    expect(took).toBeLessThan(1000);
  });

  test("a list that stays empty is no servers: settled after listMs, not the cap", async () => {
    const start = Date.now();
    let calls = 0;
    await mcpSettled(async () => (calls++, []), { capMs: 5000, pollMs: 5, listMs: 60 });
    const took = Date.now() - start;
    expect(took).toBeGreaterThanOrEqual(55);
    expect(took).toBeLessThan(1000);
    expect(calls).toBeGreaterThan(1);
  });

  test("a failed, signed-out or disabled server doesn't hold the turn up", async () => {
    let calls = 0;
    await mcpSettled(async () => (calls++, [server("a", "failed"), server("b", "needs-auth"), server("c", "disabled")]), { listMs: 0 });
    expect(calls).toBe(1);
  });

  test("gives up after the cap when a server stays pending", async () => {
    const start = Date.now();
    await mcpSettled(async () => [server("slow", "pending")], { capMs: 60, pollMs: 10 });
    const took = Date.now() - start;
    expect(took).toBeGreaterThanOrEqual(55);
    expect(took).toBeLessThan(1000);
  });

  test("a status call that fails, or an abort, ends the wait", async () => {
    await mcpSettled(async () => {
      throw new Error("no control channel");
    });
    const stop = new AbortController();
    let calls = 0;
    const wait = mcpSettled(async () => (calls++ === 0 && stop.abort(), [server("slow", "pending")]), { pollMs: 1, signal: stop.signal });
    await wait;
    expect(calls).toBe(1);
  });
});

describe("turnPrompt", () => {
  test("counts the prompt as sent at once, sends it once ready, then keeps the input open until the turn is done", async () => {
    let ready = () => {};
    let done = () => {};
    const sent = new Set<string>();
    const gen = turnPrompt("hello", new Promise((r) => (ready = r)), new Promise((r) => (done = r)), { id: "p1", sent });
    let first: unknown = null;
    expect([...sent]).toEqual(["p1"]);
    const next = gen.next().then((r) => (first = r));
    await Bun.sleep(5);
    expect(first).toBeNull();
    ready();
    await next;
    expect(first).toEqual({ done: false, value: { type: "user", message: { role: "user", content: "hello" }, parent_tool_use_id: null, uuid: "p1" } });
    expect([...sent]).toEqual(["p1"]);
    let finished = false;
    const last = gen.next().then((r) => (finished = r.done === true));
    await Bun.sleep(5);
    expect(finished).toBe(false);
    done();
    await last;
    expect(finished).toBe(true);
  });

  test("sends each queued reply as it comes, with its id (D0117)", async () => {
    let done = () => {};
    const items: { id: string; prompt: string }[] = [];
    let wake = () => {};
    const queue = { take: () => items.splice(0), wait: () => new Promise<void>((r) => (wake = r)) };
    const sent = new Set<string>();
    const gen = turnPrompt("hello", Promise.resolve(), new Promise((r) => (done = r)), { id: "p1", queue, sent });
    await gen.next();
    const second = gen.next();
    await Bun.sleep(5);
    items.push({ id: "q1", prompt: "and this" });
    wake();
    expect((await second).value).toMatchObject({ message: { content: "and this" }, uuid: "q1" });
    expect([...sent]).toEqual(["p1", "q1"]);
    const end = gen.next();
    done();
    expect((await end).done).toBe(true);
  });
});

describe("background agents (D0116)", () => {
  const tasks = (list: Record<string, unknown>[]) => msg({ type: "system", subtype: "background_tasks_changed", tasks: list });
  const result = (text: string) => msg({ type: "result", subtype: "success", is_error: false, result: text, total_cost_usd: 1, duration_ms: 10 });
  const said = (text: string) => msg({ type: "assistant", message: { content: [{ type: "text", text }] } });
  const research = { task_id: "t1", task_type: "local_agent", subagent_type: "general-purpose", description: "Research  market leaders" };
  /** The messages one by one; `gate` holds the rest back until it resolves. */
  async function* script(before: SDKMessage[], gate: Promise<void> = Promise.resolve(), after: SDKMessage[] = []): AsyncGenerator<SDKMessage> {
    yield* before;
    await gate;
    yield* after;
  }
  const all = async (it: AsyncIterable<unknown>) => {
    const out: unknown[] = [];
    for await (const o of it) out.push(o);
    return out;
  };

  test("are agents, workflows and shells at work, not watchers or housekeeping", () => {
    expect(backgroundAgents(said("hi"))).toBeNull();
    expect(
      backgroundAgents(
        tasks([
          research,
          { task_id: "t2", task_type: "local_workflow", description: "Review" },
          { task_id: "t3", task_type: "local_bash", description: "Run  the stress test" },
          { task_id: "t4", task_type: "local_agent", description: "Watch", ambient: true },
          { task_id: "t6", task_type: "monitor", description: "Watch the log" },
          { task_id: "t7", task_type: "local_bash", description: "" },
          { task_id: "t5", task_type: "local_agent", description: "x".repeat(300) },
        ]),
      ),
    ).toEqual([
      { id: "t1", description: "Research market leaders", type: "general-purpose" },
      { id: "t2", description: "Review", type: "workflow" },
      { id: "t3", description: "Run the stress test", type: "shell" },
      { id: "t7", description: "A command", type: "shell" },
      { id: "t5", description: "x".repeat(MAX_AGENT_DESCRIPTION) },
    ]);
  });

  test("each agent says the tool it used last, from task_progress; a shell never does", async () => {
    const progress = (task_id: string, last_tool_name?: string) => msg({ type: "system", subtype: "task_progress", task_id, description: "x", usage: { total_tokens: 1, tool_uses: 1, duration_ms: 1 }, ...(last_tool_name ? { last_tool_name } : {}) });
    const shell = { task_id: "t3", task_type: "local_bash", description: "Run the tests" };
    const out = await all(followTurn(script([tasks([research, shell]), progress("t1", "Read"), progress("t1", "Read"), progress("t3", "Bash"), progress("t1"), progress("t1", "Grep"), tasks([research]), tasks([]), result("Done.")])));
    expect(out.filter((o) => (o as { type: string }).type === "agents").map((o) => (o as { agents: unknown }).agents)).toEqual([
      [{ id: "t1", description: "Research market leaders", type: "general-purpose" }, { id: "t3", description: "Run the tests", type: "shell" }],
      [{ id: "t1", description: "Research market leaders", type: "general-purpose", lastTool: "Read" }, { id: "t3", description: "Run the tests", type: "shell" }],
      [{ id: "t1", description: "Research market leaders", type: "general-purpose", lastTool: "Grep" }, { id: "t3", description: "Run the tests", type: "shell" }],
      [{ id: "t1", description: "Research market leaders", type: "general-purpose", lastTool: "Grep" }],
      [],
    ]);
  });

  test("a result while they work doesn't end the turn: the one after they are done does", async () => {
    const out = await all(followTurn(script([said("Waiting on the agent."), tasks([research]), result("Waiting on the agent."), tasks([]), said("The agent found three."), result("The agent found three.")])));
    expect(out.filter((o) => !["session_id", "written"].includes((o as { type: string }).type))).toEqual([
      { type: "event", event: { kind: "assistant_text", text: "Waiting on the agent." } },
      { type: "agents", agents: [{ id: "t1", description: "Research market leaders", type: "general-purpose" }] },
      { type: "agents", agents: [] },
      { type: "event", event: { kind: "assistant_text", text: "The agent found three." } },
      { type: "event", event: { kind: "result", ok: true, text: "The agent found three.", costUsd: 1, durationMs: 10 } },
    ]);
  });

  test("with none at work the first result ends it, and a failed one always does", async () => {
    const out = await all(followTurn(script([result("Done."), said("never")])));
    expect(out.at(-1)).toEqual({ type: "event", event: { kind: "result", ok: true, text: "Done.", costUsd: 1, durationMs: 10 } });
    const failed = msg({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["boom"], total_cost_usd: 1, duration_ms: 1 });
    const out2 = await all(followTurn(script([tasks([research]), failed, said("never")])));
    expect((out2.at(-1) as { event: { ok: boolean } }).event.ok).toBe(false);
  });

  test("a result before every prompt sent is taken up doesn't end the turn (D0117)", async () => {
    const echo = (uuid: string, text: string) => msg({ type: "user", isReplay: true, uuid, message: { role: "user", content: text } });
    const sent = new Set(["p1", "q1"]);
    // A resumed conversation first runs Claude Code's own notice, then the prompt; a reply queued meanwhile runs after.
    const out = await all(followTurn(script([result(""), echo("p1", "status?"), said("All three were cut off."), result("All three were cut off."), echo("q1", "and now?"), said("Starting them again."), result("Starting them again.")]), { sent }));
    expect(out.filter((o) => !["session_id", "written"].includes((o as { type: string }).type))).toEqual([
      { type: "taken", id: "p1" },
      { type: "event", event: { kind: "assistant_text", text: "All three were cut off." } },
      { type: "taken", id: "q1" },
      { type: "event", event: { kind: "assistant_text", text: "Starting them again." } },
      { type: "event", event: { kind: "result", ok: true, text: "Starting them again.", costUsd: 1, durationMs: 10 } },
    ]);
    expect(sent.size).toBe(0);
  });

  test("a notice turn's result while the MCP servers still connect doesn't end the person's turn", async () => {
    let ready = () => {};
    let done = () => {};
    const sent = new Set<string>();
    const prompt = turnPrompt("where is this running?", new Promise((r) => (ready = r)), new Promise((r) => (done = r)), { id: "p1", sent });
    // As Claude Code on resume: its own notice of a stopped background shell ends at once, before the prompt is ready.
    async function* claude(): AsyncGenerator<SDKMessage> {
      const input = prompt[Symbol.asyncIterator]();
      const first = input.next();
      yield result("");
      ready();
      const taken = (await first).value as { uuid: string; message: { content: string } };
      yield msg({ type: "user", isReplay: true, uuid: taken.uuid, message: { role: "user", content: taken.message.content } });
      yield said("In a background shell.");
      yield result("In a background shell.");
    }
    const out = await all(followTurn(claude(), { sent }));
    done();
    expect(out.filter((o) => !["session_id", "written"].includes((o as { type: string }).type))).toEqual([
      { type: "taken", id: "p1" },
      { type: "event", event: { kind: "assistant_text", text: "In a background shell." } },
      { type: "event", event: { kind: "result", ok: true, text: "In a background shell.", costUsd: 1, durationMs: 10 } },
    ]);
  });

  const state = (to: string) => msg({ type: "system", subtype: "session_state_changed", state: to });
  const echo = (uuid: string, text: string) => msg({ type: "user", isReplay: true, uuid, message: { role: "user", content: text } });

  test("with Claude Code's state, the turn ends when it is idle, not at a result in between (D0118)", async () => {
    // As the stress test saw: the agents hand back one by one, each a model turn with a result, then idle.
    const out = await all(
      followTurn(
        script([state("running"), echo("p1", "go"), tasks([research]), said("Waiting."), result("Waiting."), tasks([]), said("Waiting."), result("Waiting."), said("APPLE, BANANA, CHERRY"), result("APPLE, BANANA, CHERRY"), state("idle"), said("never")]),
        { sent: new Set(["p1"]) },
      ),
    );
    expect(out.filter((o) => (o as { type: string }).type === "event").map((o) => (o as { event: unknown }).event)).toEqual([
      { kind: "assistant_text", text: "Waiting." },
      { kind: "assistant_text", text: "Waiting." },
      { kind: "assistant_text", text: "APPLE, BANANA, CHERRY" },
      { kind: "result", ok: true, text: "APPLE, BANANA, CHERRY", costUsd: 1, durationMs: 10 },
    ]);
  });

  test("idle before the person's prompt is taken up doesn't end it: Claude Code's own notice came first (D0118)", async () => {
    const sent = new Set(["p1"]);
    const out = await all(followTurn(script([state("running"), result(""), state("idle"), echo("p1", "was it done?"), state("running"), said("It was stopped."), result("It was stopped."), state("idle")]), { sent }));
    expect(out.at(-1)).toEqual({ type: "event", event: { kind: "result", ok: true, text: "It was stopped.", costUsd: 1, durationMs: 10 } });
  });

  test("a failed result ends it at once, idle or not", async () => {
    const failed = msg({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["boom"], total_cost_usd: 1, duration_ms: 1 });
    const out = await all(followTurn(script([state("running"), failed, said("never")])));
    expect((out.at(-1) as { event: { ok: boolean } }).event.ok).toBe(false);
  });

  test("when nothing comes after the last one is done, the result held ends it", async () => {
    let open = () => {};
    const gate = new Promise<void>((r) => (open = r));
    const out = await all(followTurn(script([tasks([research]), result("Waiting."), tasks([])], gate, [said("too late")]), { settleMs: 20 }));
    open();
    expect(out.at(-1)).toEqual({ type: "event", event: { kind: "result", ok: true, text: "Waiting.", costUsd: 1, durationMs: 10 } });
  });
});

describe("tasks said as they go (D0122)", () => {
  const sys = (o: Record<string, unknown>) => msg({ type: "system", ...o });
  const tasks = (list: Record<string, unknown>[]) => sys({ subtype: "background_tasks_changed", tasks: list });
  const state = (to: string) => sys({ subtype: "session_state_changed", state: to });
  const result = (text: string) => msg({ type: "result", subtype: "success", is_error: false, result: text, total_cost_usd: 1, duration_ms: 10 });
  const said = (text: string) => msg({ type: "assistant", message: { content: [{ type: "text", text }] } });
  const shell = { task_id: "b1", run_id: "r1", task_type: "local_bash", description: "Run the dev server" };
  const started = (o: Record<string, unknown>) => sys({ subtype: "task_started", ...o });
  const notified = (o: Record<string, unknown>) => sys({ subtype: "task_notification", output_file: "", summary: "", ...o });
  async function* script(list: SDKMessage[]): AsyncGenerator<SDKMessage> {
    yield* list;
  }
  const all = async (it: AsyncIterable<unknown>) => {
    const out: unknown[] = [];
    for await (const o of it) out.push(o);
    return out;
  };
  const eventsOf = (out: unknown[]) => out.filter((o) => (o as { type: string }).type === "event").map((o) => (o as { event: unknown }).event);

  test("idle while a background shell runs doesn't end the turn: ending it would end the shell", async () => {
    const out = await all(
      followTurn(
        script([
          state("running"),
          tasks([shell]),
          started({ ...shell, tool_use_id: "u1", is_backgrounded: true }),
          said("started"),
          result("started"),
          state("idle"),
          notified({ task_id: "b1", run_id: "r1", tool_use_id: "u1", status: "completed" }),
          tasks([]),
          state("running"),
          said("It printed ready."),
          result("It printed ready."),
          state("idle"),
          said("never"),
        ]),
      ),
    );
    expect(eventsOf(out)).toEqual([
      { kind: "assistant_text", text: "started" },
      { kind: "task_ended", taskId: "b1", toolUseId: "u1", description: "Run the dev server", type: "shell", status: "completed" },
      { kind: "assistant_text", text: "It printed ready." },
      { kind: "result", ok: true, text: "It printed ready.", costUsd: 1, durationMs: 10 },
    ]);
  });

  test("idle, the last task gone and nothing more: the result held ends it after a short wait", async () => {
    const out = await all(followTurn(script([state("running"), tasks([shell]), result("started"), state("idle"), tasks([])]), { idleSettleMs: 10 }));
    expect(out.at(-1)).toEqual({ type: "event", event: { kind: "result", ok: true, text: "started", costUsd: 1, durationMs: 10 } });
  });

  test("failed and stopped ends are said; a foreground subagent's isn't, its call's result says it", () => {
    const w = new TaskWatch();
    w.take(started({ task_id: "a1", run_id: "r", task_type: "local_agent", subagent_type: "Explore", description: "Look", tool_use_id: "u1", is_backgrounded: false }));
    expect(w.list()).toEqual([{ id: "a1", description: "Look", type: "Explore", foreground: true }]);
    w.take(sys({ subtype: "task_progress", task_id: "a1", description: "Running Read notch.ts", last_tool_name: "Read", usage: {} }));
    expect(w.list()).toEqual([{ id: "a1", description: "Look", type: "Explore", lastTool: "Read", foreground: true }]);
    expect(w.take(notified({ task_id: "a1", run_id: "r", status: "completed" }))).toEqual([]);
    expect(w.list()).toEqual([]);

    w.take(tasks([shell]));
    w.take(started({ ...shell, is_backgrounded: true }));
    expect(w.take(notified({ task_id: "b1", run_id: "r1", status: "failed" }))).toEqual([{ taskId: "b1", description: "Run the dev server", type: "shell", status: "failed" }]);
    // Said once per run.
    expect(w.take(notified({ task_id: "b1", run_id: "r1", status: "failed" }))).toEqual([]);
    w.take(tasks([{ task_id: "a2", run_id: "x", task_type: "local_agent", description: "Dig" }]));
    expect(w.take(notified({ task_id: "a2", run_id: "x", status: "stopped" }))).toEqual([{ taskId: "a2", description: "Dig", status: "stopped" }]);
  });

  test("an agent done while its own shell still runs hasn't come back; its resumed run has", () => {
    const w = new TaskWatch();
    const agent = { task_id: "a1", run_id: "r1", task_type: "local_agent", subagent_type: "general-purpose", description: "B sleeps" };
    w.take(tasks([agent]));
    w.take(started({ ...agent, is_backgrounded: true }));
    w.take(tasks([agent, { task_id: "b9", task_type: "local_bash", description: "Sleep", parent_task_id: "a1" }]));
    expect(w.take(notified({ task_id: "a1", run_id: "r1", status: "completed" }))).toEqual([]);
    w.take(tasks([{ ...agent, run_id: "r2" }]));
    expect(w.take(notified({ task_id: "a1", run_id: "r2", status: "completed" }))).toEqual([{ taskId: "a1", description: "B sleeps", type: "general-purpose", status: "completed" }]);
  });

  test("a turn that ends while one still works says it was cut off, there and after a restart", async () => {
    const { Store } = await import("../../src/runner/store");
    const dir = mkdtempSync(join(tmpdir(), "cleat-cutoff-"));
    const at = new Date().toISOString();
    const store = new Store(dir);
    store.create({ id: "s", claudeSessionId: null, workspace: "w", cwd: "/w", title: "t", source: "cleat", status: "running", createdAt: at, updatedAt: at, lastSeq: 0 });
    store.update("s", { agents: [{ id: "b1", description: "Run the dev server", type: "shell" }, { id: "a1", description: "Look", foreground: true }] });
    const again = new Store(dir);
    expect(again.events("s").map((e) => e.kind)).toEqual(["task_ended", "error"]);
    expect(again.events("s")[0]).toMatchObject({ kind: "task_ended", taskId: "b1", type: "shell", status: "cut_off" });
  });
});

test("a session's agents are kept while its turn runs and dropped when it ends", async () => {
  const { Store } = await import("../../src/runner/store");
  const store = new Store(mkdtempSync(join(tmpdir(), "cleat-agents-")));
  const at = new Date().toISOString();
  store.create({ id: "s", claudeSessionId: null, workspace: "w", cwd: "/w", title: "t", source: "cleat", status: "running", createdAt: at, updatedAt: at, lastSeq: 0 });
  const agents = [{ id: "t1", description: "Research" }];
  expect(store.update("s", { agents }).agents).toEqual(agents);
  // An approval answered sets it running again: the agents still work.
  expect(store.update("s", { status: "running" }).agents).toEqual(agents);
  expect(store.update("s", { agents: [] }).agents).toBeUndefined();
  store.update("s", { agents });
  expect(store.update("s", { status: "idle" }).agents).toBeUndefined();
});

test("Claude Code's own system prompt, with the hand-off asked through AskUserQuestion (D0120)", () => {
  expect(claudeOptions(input, new AbortController(), () => {}, false).systemPrompt).toEqual({ type: "preset", preset: "claude_code", append: HAND_OFF });
  expect(HAND_OFF).toContain("AskUserQuestion");
  expect(HAND_OFF).toContain('"Done"');
});

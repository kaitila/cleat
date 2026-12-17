// The slash commands (D0087): GET /api/commands, what the runner keeps per folder and agent, how it
// refreshes, what the real driver makes of the SDK's lists, and a "/name args" reaching the agent.
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { CommandsResponse, ErrorResponse, SlashCommand } from "../../src/shared/protocol";
import type { AgentDriver } from "../../src/runner/agent";
import { commandsOf, commandsOptions, commandsWatch, MAX_COMMAND_DESCRIPTION } from "../../src/runner/agent-claude";
import { FAKE_COMMANDS, FAKE_LEARNED, fakeDriver } from "../../src/runner/agent-fake";
import { Commands } from "../../src/runner/commands";
import { connect, settled, testRunner, type TestRunner } from "./helpers";

const listOf = async (runner: TestRunner, query: string) => ((await (await runner.get(`/api/commands?${query}`)).json()) as CommandsResponse).commands;
const command = (name: string): SlashCommand => ({ name, description: name, source: "project" });
/** A driver whose folder has these commands, counting how often it is asked. */
function listing(answer: (cwd: string) => Promise<SlashCommand[]>): { driver: AgentDriver; asked: string[] } {
  const asked: string[] = [];
  return { asked, driver: { ...fakeDriver(1), commands: ({ agent, cwd }) => (asked.push(`${agent} ${cwd}`), answer(cwd)) } };
}

describe("GET /api/commands", () => {
  const runner = testRunner();
  afterAll(() => runner.stop());

  test("a workspace's commands, with what each does and where it comes from; on its own agent unless another is named", async () => {
    expect(await listOf(runner, "workspace=work")).toEqual(FAKE_COMMANDS);
    expect(await listOf(runner, "workspace=work&agent=claude")).toEqual(FAKE_COMMANDS);
    expect(await listOf(runner, "workspace=work&agent=codex")).toEqual([]);
    for (const c of FAKE_COMMANDS) expect(c.description && ["builtin", "project", "user", "plugin", "skill"].includes(c.source)).toBe(true);
  });

  test("a session's commands, and they are refreshed when its turn says they changed", async () => {
    const socket = await connect(runner);
    const session = await runner.startSession("hello");
    await settled(socket, session.id);
    expect(await listOf(runner, `session=${session.id}`)).toEqual(FAKE_COMMANDS);
    const learning = await runner.startSession("learn a command");
    await settled(socket, learning.id);
    const now = [...FAKE_COMMANDS, FAKE_LEARNED];
    expect(await listOf(runner, `session=${learning.id}`)).toEqual(now);
    // The same folder: the other session and the pop-up see it too.
    expect(await listOf(runner, `session=${session.id}`)).toEqual(now);
    expect(await listOf(runner, "workspace=work")).toEqual(now);
    socket.close();
  });

  test("what it can't answer", async () => {
    const error = async (query: string) => {
      const res = await runner.get(`/api/commands${query}`);
      return [res.status, ((await res.json()) as ErrorResponse).error];
    };
    expect(await error("")).toEqual([400, "give workspace or session"]);
    expect(await error("?workspace=work&session=x")).toEqual([400, "give workspace or session"]);
    expect(await error("?workspace=nope")).toEqual([400, 'unknown workspace "nope"']);
    expect(await error("?workspace=work&agent=gemini")).toEqual([400, "agent must be one of claude, codex"]);
    expect(await error("?workspace=gone")).toEqual([400, `the folder is missing: ${join(runner.dir, "gone")}`]);
    expect(await error("?session=nope")).toEqual([404, "no such session"]);
  });

  test("another site gets nothing: refusal() turns away its Origin and Host, and a request without an Origin by where the browser says it came from", async () => {
    const status = async (headers: Record<string, string>) => (await fetch(`${runner.url}/api/commands?workspace=work`, { headers })).status;
    expect(await status({ origin: "https://example.com" })).toBe(403);
    expect(await status({ host: "example.com" })).toBe(403);
    expect(await status({ "sec-fetch-site": "cross-site" })).toBe(403);
    expect(await status({ "sec-fetch-site": "same-origin", origin: runner.url })).toBe(200);
  });

  test("an agent that fails to list them is a 502, and the next ask tries again", async () => {
    let fails = true;
    const { driver } = listing(async () => {
      if (fails) throw new Error("no login");
      return [command("deploy")];
    });
    const failing = testRunner({ driver });
    const res = await failing.get("/api/commands?workspace=work");
    expect([res.status, await res.json()]).toEqual([502, { error: "no login" }]);
    fails = false;
    expect(await listOf(failing, "workspace=work")).toEqual([command("deploy")]);
    await failing.stop();
  });
});

describe("sending a command", () => {
  test("/name args reaches the agent as that prompt, to start a session and to continue it", async () => {
    const prompts: { prompt: string; resume: string | null }[] = [];
    const fake = fakeDriver(1);
    const driver: AgentDriver = {
      ...fake,
      run: (input) => {
        prompts.push({ prompt: input.prompt, resume: input.resume });
        return fake.run(input);
      },
    };
    const runner = testRunner({ driver });
    const socket = await connect(runner);
    const session = await runner.startSession("/deploy staging now");
    await settled(socket, session.id);
    expect((await runner.post(`/api/sessions/${session.id}/messages`, { prompt: "/compact keep the plan" })).status).toBe(202);
    await socket.waitFor((m) => m.type === "event" && m.event.kind === "assistant_text" && m.event.text === "You said: /compact keep the plan");
    expect(prompts).toEqual([{ prompt: "/deploy staging now", resume: null }, { prompt: "/compact keep the plan", resume: expect.stringMatching(/^fake-/) }]);
    socket.close();
    await runner.stop();
  });
});

describe("what is kept", () => {
  test("a folder is asked about once, however many ask at once, and per agent", async () => {
    const { driver, asked } = listing(async (cwd) => [command(cwd)]);
    const commands = new Commands(driver);
    const [a, b] = await Promise.all([commands.get("claude", "/a"), commands.get("claude", "/a")]);
    expect(a).toEqual([command("/a")]);
    expect(b).toEqual(a);
    await commands.get("claude", "/a");
    await commands.get("codex", "/a");
    await commands.get("claude", "/b");
    expect(asked).toEqual(["claude /a", "codex /a", "claude /b"]);
  });

  test("a turn's list wins over an ask that was under way when it came", async () => {
    let answer = (_: SlashCommand[]) => {};
    const { driver } = listing(() => new Promise((r) => (answer = r)));
    const commands = new Commands(driver);
    const asking = commands.get("claude", "/a");
    const turn = commands.watched().run({ agent: "claude", prompt: "hi", cwd: "/a", resume: null, permissionMode: "auto", signal: new AbortController().signal, approve: async () => "deny" });
    for await (const _ of turn);
    answer([command("old")]);
    expect(await asking).toEqual(FAKE_COMMANDS);
    expect(await commands.get("claude", "/a")).toEqual(FAKE_COMMANDS);
  });

  test("an agent that never answers is given up on, and told so; so are the asks under way when the runner stops", async () => {
    const signals: AbortSignal[] = [];
    const driver: AgentDriver = { ...fakeDriver(1), commands: ({ signal }) => (signals.push(signal), new Promise(() => {})) };
    expect(new Commands(driver, 10).get("claude", "/a")).rejects.toThrow("the agent didn't list its commands in time");
    const stopping = new Commands(driver);
    const asked = stopping.get("claude", "/a");
    stopping.stop();
    expect(asked).rejects.toThrow("stopped");
    await Bun.sleep(30);
    expect(signals.map((s) => s.aborted)).toEqual([true, true]);
  });

  test("a driver without commands has none", async () => {
    expect(await new Commands({ run: fakeDriver().run }).get("claude", "/a")).toEqual([]);
  });
});

describe("the SDK's lists", () => {
  const sdk = (name: string, description = "", more: { builtin?: boolean; argumentHint?: string; aliases?: string[] } = {}) => ({ name, description, argumentHint: "", ...more });

  test("where each comes from, read off Claude Code's own marks, which leave the description", () => {
    expect(
      commandsOf([
        sdk("hello", "Say hello (project)", { argumentHint: "<name>" }),
        sdk("mail", "Send mail (user)"),
        sdk("kit:notes", "(kit) Writes notes\n  from a talk", { aliases: ["notes"] }),
        sdk("pdf", "Reads PDFs (and forms)"),
        sdk("compact", "Free up context", { builtin: true }),
      ]),
    ).toEqual([
      { name: "hello", description: "Say hello", source: "project", argumentHint: "<name>" },
      { name: "mail", description: "Send mail", source: "user" },
      { name: "kit:notes", description: "Writes notes from a talk", source: "plugin", aliases: ["notes"] },
      { name: "pdf", description: "Reads PDFs (and forms)", source: "skill" },
      { name: "compact", description: "Free up context", source: "builtin" },
    ]);
  });

  test("the terminal's own and the internal ones are left out; a person's own command of such a name stays", () => {
    const list = [sdk("color", "", { builtin: true }), sdk("vim", "", { builtin: true }), sdk("__remote", "", { builtin: true }), sdk("focus", "Mine (project)"), sdk("usage", "", { builtin: true })];
    expect(commandsOf(list).map((c) => c.name)).toEqual(["vim", "focus", "usage"]);
    expect(commandsOf(list, ["vim"]).map((c) => c.name)).toEqual(["color", "focus", "usage"]);
  });

  test("a name once, Claude Code's own when it has it, and a long description cut", () => {
    const [verify, ...rest] = commandsOf([sdk("verify", "Mine (project)"), sdk("verify", "Its own", { builtin: true }), sdk("verify", "Other (user)")]);
    expect([verify!.source, verify!.description, rest.length]).toEqual(["builtin", "Its own", 0]);
    expect(commandsOf([sdk("long", "x".repeat(900))])[0]!.description).toHaveLength(MAX_COMMAND_DESCRIPTION);
  });

  test("a turn reports them at init, without the ones init names as the terminal's, and again on commands_changed", async () => {
    const message = (m: Record<string, unknown>) => ({ type: "system", session_id: "s", ...m }) as unknown as SDKMessage;
    const reports: string[][] = [];
    const watch = commandsWatch(async () => [sdk("vim", "", { builtin: true }), sdk("usage", "", { builtin: true })], (list) => reports.push(list.map((c) => c.name)));
    watch(message({ subtype: "init", terminal_slash_commands: ["vim"] }));
    await Bun.sleep(0);
    watch(message({ subtype: "status" }));
    watch(message({ subtype: "commands_changed", commands: [sdk("vim", "", { builtin: true }), sdk("usage", "", { builtin: true }), sdk("new", "(project)")] }));
    expect(reports).toEqual([["usage"], ["usage", "new"]]);
  });

  test("a push that comes while init's list is on its way is the newer one; a list that can't be had changes nothing", async () => {
    const reports: string[][] = [];
    const message = (m: Record<string, unknown>) => ({ type: "system", session_id: "s", ...m }) as unknown as SDKMessage;
    let answer = (_: ReturnType<typeof sdk>[]) => {};
    const watch = commandsWatch(() => new Promise((r) => (answer = r)), (list) => reports.push(list.map((c) => c.name)));
    watch(message({ subtype: "init" }));
    watch(message({ subtype: "commands_changed", commands: [sdk("new")] }));
    answer([sdk("old")]);
    await Bun.sleep(0);
    expect(reports).toEqual([["new"]]);
    commandsWatch(() => Promise.reject(new Error("closed")), (list) => reports.push(list.map((c) => c.name)))(message({ subtype: "init" }));
    await Bun.sleep(0);
    expect(reports).toHaveLength(1);
  });

  test("asking without a turn runs no hooks and no MCP servers, keeps no transcript and skips no permission", () => {
    const options = commandsOptions("/tmp/work", new AbortController());
    expect(options).toMatchObject({ cwd: "/tmp/work", strictMcpConfig: true, persistSession: false, settings: { disableAllHooks: true } });
    // Not narrowed: the folder's and the person's own commands are in the settings' folders.
    for (const key of ["settingSources", "permissionMode", "allowDangerouslySkipPermissions", "mcpServers"]) expect(key in options).toBe(false);
  });
});

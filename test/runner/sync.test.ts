// The transcript sync (src/runner/sync.ts, D0015), against transcripts kept in memory: terminal sessions
// imported, their history read on first request, growth streamed as events, the runner's own turns
// never taken for another process's, and the reply guard for a session open in a terminal.
import { afterEach, describe, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKSessionInfo, SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { OPEN_IN_TERMINAL, STILL_AT_WORK, type EventsResponse, type SessionEvent, type SessionMeta, type NotificationsResponse, type SessionsResponse } from "../../src/shared/protocol";
import type { AgentDriver } from "../../src/runner/agent";
import type { Handover } from "../../src/runner/held";
import { claudeEnv, claudeOptions, ENTRYPOINT } from "../../src/runner/agent-claude";
import { BUSY } from "../../src/runner/sessions";
import { MAX_AGE_MS, MAX_PER_WORKSPACE, OPEN_MS, UNTITLED, eventsOf, isMainCheckout, taskEndOf, titleFrom, type Transcripts } from "../../src/runner/sync";
import { connect, settled, testRunner, type Socket, type TestRunner } from "./helpers";

/** Transcripts in memory. Every write moves the transcript's lastModified to now, as a file's mtime. */
class FakeTranscripts implements Transcripts {
  readonly all = new Map<string, { info: SDKSessionInfo; messages: SessionMessage[] }>();
  reads = 0;

  write(sessionId: string, cwd: string, messages: SessionMessage[], at = Date.now(), info: Partial<SDKSessionInfo> = {}): void {
    const t = this.all.get(sessionId) ?? { info: { sessionId, summary: "", lastModified: at, cwd, createdAt: at }, messages: [] };
    t.messages.push(...messages);
    t.info = { ...t.info, ...info, lastModified: Math.max(at, t.info.lastModified + 1) };
    if (!t.info.firstPrompt) t.info.firstPrompt = textOf(messages.find((m) => m.type === "user"));
    this.all.set(sessionId, t);
  }

  async list(dir: string, limit: number): Promise<SDKSessionInfo[]> {
    return [...this.all.values()]
      .filter((t) => t.info.cwd === dir || t.info.cwd?.startsWith(`${dir}/.claude/worktrees/`))
      .map((t) => ({ ...t.info }))
      .sort((a, b) => b.lastModified - a.lastModified)
      .slice(0, limit);
  }

  async info(sessionId: string): Promise<SDKSessionInfo | undefined> {
    const t = this.all.get(sessionId);
    return t && { ...t.info };
  }

  async messages(sessionId: string): Promise<SessionMessage[]> {
    this.reads++;
    return [...(this.all.get(sessionId)?.messages ?? [])];
  }
}

function textOf(m: SessionMessage | undefined): string | undefined {
  const content = (m?.message as { content?: unknown } | undefined)?.content;
  return typeof content === "string" ? content : undefined;
}

const base = (type: SessionMessage["type"], message: unknown, ts?: string): SessionMessage =>
  ({ type, uuid: crypto.randomUUID(), session_id: "s", message, parent_tool_use_id: null, parent_agent_id: null, ...(ts ? { timestamp: ts } : {}) }) as SessionMessage;
const user = (text: string, ts?: string) => base("user", { role: "user", content: text }, ts);
const assistant = (text: string, end = true) => base("assistant", { role: "assistant", content: [{ type: "text", text }], stop_reason: end ? "end_turn" : null });
const toolUse = (id: string) => base("assistant", { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }], stop_reason: "tool_use" });
const toolResult = (id: string) => base("user", { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text: "a.txt" }] }] });

/** A driver that writes its turn to the transcript, as Claude Code does, and answers "ok". */
function writingDriver(t: FakeTranscripts): AgentDriver {
  return {
    async *run(input) {
      const id = input.resume ?? `claude-${crypto.randomUUID()}`;
      yield { type: "session_id", id };
      t.write(id, input.cwd, [user(input.prompt), assistant("ok")]);
      await Bun.sleep(30);
      yield { type: "event", event: { kind: "assistant_text", text: "ok" } };
      yield { type: "event", event: { kind: "result", ok: true, text: "ok" } };
    },
  };
}

const SYNC = { pollMs: 20, idleMs: 80 };
const runners: TestRunner[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.close();
  for (const r of runners.splice(0)) await r.stop();
});

function runner(t: FakeTranscripts, options: { dir?: string; driver?: AgentDriver } = {}): TestRunner {
  const r = testRunner({ ...options, sync: { transcripts: t, ...SYNC } });
  runners.push(r);
  return r;
}

async function socketOf(r: TestRunner): Promise<Socket> {
  const s = await connect(r);
  sockets.push(s);
  return s;
}

const workPath = (r: TestRunner) => r.config.workspaces.find((w) => w.name === "work")!.path;
const sessionsOf = async (r: TestRunner) => ((await (await r.get("/api/sessions")).json()) as SessionsResponse).sessions;
const eventsFrom = async (r: TestRunner, id: string) => ((await (await r.get(`/api/sessions/${id}/events`)).json()) as EventsResponse).events;
const kinds = (events: SessionEvent[]) => events.map((e) => e.kind);

async function until<T>(what: string, check: () => Promise<T | undefined> | T | undefined, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = await check();
    if (found !== undefined) return found;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const terminalSession = (r: TestRunner) => until("a terminal session", async () => (await sessionsOf(r)).find((s) => s.source === "terminal"));

describe("eventsOf", () => {
  test("maps user, assistant, tool calls and results to the turn's event kinds, and ends a turn with result", () => {
    expect(eventsOf(user("hi"))).toEqual([{ kind: "user", text: "hi" }]);
    expect(eventsOf(toolUse("t1"))).toEqual([{ kind: "tool_use", toolUseId: "t1", name: "Bash", input: { command: "ls" } }]);
    expect(eventsOf(toolResult("t1"))).toEqual([{ kind: "tool_result", toolUseId: "t1", content: "a.txt", isError: false }]);
    expect(eventsOf(assistant("done"))).toEqual([{ kind: "assistant_text", text: "done" }, { kind: "result", ok: true, text: "done" }]);
    expect(eventsOf(assistant("thinking aloud", false))).toEqual([{ kind: "assistant_text", text: "thinking aloud" }]);
  });

  test("leaves out a subagent's messages and the text Claude Code keeps for itself", () => {
    expect(eventsOf({ ...assistant("inner"), parent_tool_use_id: "t1" })).toEqual([]);
    expect(eventsOf(user("<local-command-caveat>Caveat: ...</local-command-caveat>"))).toEqual([]);
    expect(eventsOf(user("<system-reminder>x</system-reminder>"))).toEqual([]);
    expect(eventsOf(user("<task-notification> <task-id>bx1p4z5ju</task-id> <status>completed</status></task-notification>"))).toEqual([]);
    expect(eventsOf(user('<system-reminder id="1bec00cd199361c6">\nx</system-reminder>'))).toEqual([]);
    expect(eventsOf(user('<agent-message from="a6ca7514a0ea0c3b7">\n[Subagent hand-back] The report follows:\n  Findings</agent-message>'))).toEqual([]);
    expect(eventsOf(user('<cross-session-message from="b8d571cb">hello</cross-session-message>'))).toEqual([]);
    expect(eventsOf(base("system", { content: "compacted" }))).toEqual([]);
    expect(eventsOf(user("<local-command-stdout>Compacted</local-command-stdout>"))).toEqual([]);
    expect(eventsOf(user("<local-command-stderr>No such model</local-command-stderr>"))).toEqual([]);
  });

  test("a slash command reads as the person typed it", () => {
    const command = (name: string, args: string) => user(`<command-name>${name}</command-name>\n            <command-message>x</command-message>\n            <command-args>${args}</command-args>`);
    expect(eventsOf(command("/compact", ""))).toEqual([{ kind: "user", text: "/compact" }]);
    expect(eventsOf(command("/model", "opus"))).toEqual([{ kind: "user", text: "/model opus" }]);
  });

  test("keeps the person's text that only looks like such a tag", () => {
    expect(eventsOf(user("<agent-messages> are what?"))).toEqual([{ kind: "user", text: "<agent-messages> are what?" }]);
    expect(eventsOf(user('what does <agent-message from="x"> mean?'))).toEqual([{ kind: "user", text: 'what does <agent-message from="x"> mean?' }]);
  });

  test("titleFrom: custom title, else summary, else first prompt, cut to 80 characters", () => {
    const info = { sessionId: "s", lastModified: 0, summary: "" };
    expect(titleFrom({ ...info, customTitle: "Named", summary: "Sum", firstPrompt: "First" })).toBe("Named");
    expect(titleFrom({ ...info, summary: "Sum", firstPrompt: "First" })).toBe("Sum");
    expect(titleFrom({ ...info, firstPrompt: "First line\nsecond" })).toBe("First line");
    expect(titleFrom({ ...info, firstPrompt: "x".repeat(100) })).toHaveLength(80);
    expect(titleFrom(info)).toBe(UNTITLED);
  });
});

describe("claudeOptions for the sync", () => {
  const input = { agent: "claude" as const, prompt: "hi", cwd: "/tmp/work", resume: null, title: "My task", permissionMode: "auto" as const, signal: new AbortController().signal, approve: async () => "deny" as const };

  test("names the runner as the entrypoint, so Claude Code's resume picker lists its sessions", () => {
    const env = claudeOptions(input, new AbortController(), () => {}).env!;
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBe(ENTRYPOINT);
    expect(ENTRYPOINT.startsWith("sdk")).toBe(false);
    expect(ENTRYPOINT).not.toBe("cli");
    // The rest of the runner's environment goes along, and a value already set is replaced.
    expect(claudeEnv({ PATH: "/bin", CLAUDE_CODE_ENTRYPOINT: "sdk-ts" })).toEqual({ PATH: "/bin", CLAUDE_CODE_ENTRYPOINT: ENTRYPOINT, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" });
  });

  test("a new conversation gets the session's title; a resumed one keeps its own", () => {
    expect(claudeOptions(input, new AbortController(), () => {}).title).toBe("My task");
    const resumed = claudeOptions({ ...input, resume: "abc" }, new AbortController(), () => {});
    expect(resumed.resume).toBe("abc");
    expect("title" in resumed).toBe(false);
  });
});

describe("git worktrees (D0103)", () => {
  test("only a repo's main checkout lists its worktrees", () => {
    const r = runner(new FakeTranscripts());
    const main = join(r.dir, "main");
    const tree = join(r.dir, "tree");
    mkdirSync(join(main, ".git"), { recursive: true });
    mkdirSync(join(main, "src"));
    mkdirSync(tree);
    writeFileSync(join(tree, ".git"), "gitdir: elsewhere\n");
    expect([main, join(main, "src"), tree, join(r.dir, "gone")].map(isMainCheckout)).toEqual([true, false, false, false]);
  });

  test("a session in a worktree is the workspace's, and its folder follows it there and back", async () => {
    const t = new FakeTranscripts();
    const r = runner(t);
    const tree = join(workPath(r), ".claude/worktrees/fix");
    t.write("term-1", workPath(r), [user("hello")], Date.now() - 5 * 60_000);
    const { id, updatedAt } = await terminalSession(r);
    const cwdIs = (cwd: string) => until(cwd, async () => (await sessionsOf(r)).find((s) => s.id === id && s.cwd === cwd));
    t.all.get("term-1")!.info.cwd = tree;
    expect((await cwdIs(tree)).updatedAt).toBe(updatedAt);
    t.write("term-1", tree, [user("go on"), assistant("working", false)]);
    await until("running", async () => (await sessionsOf(r)).find((s) => s.id === id && s.status === "running"));
    t.all.get("term-1")!.info.cwd = workPath(r);
    await cwdIs(workPath(r));
    t.write("term-2", tree, [user("started there")]);
    expect(await until("the second", async () => (await sessionsOf(r)).find((s) => s.claudeSessionId === "term-2"))).toMatchObject({ workspace: "work", cwd: tree });
  });

  test("a worktree that is a workspace of its own keeps its sessions", async () => {
    const t = new FakeTranscripts();
    const r = runner(t);
    const own = join(workPath(r), ".claude/worktrees/own");
    // After "work" in the list, so "work" sees the transcript first.
    r.config.workspaces.push({ name: "own", path: own, exists: true });
    t.write("term-1", own, [user("hello")]);
    expect((await terminalSession(r)).workspace).toBe("own");
  });

  test("a reply to a session whose worktree is gone names the folder", async () => {
    const t = new FakeTranscripts();
    const r = runner(t);
    const tree = join(workPath(r), ".claude/worktrees/gone");
    mkdirSync(tree, { recursive: true });
    t.write("term-1", tree, [user("hello")], Date.now() - 5 * 60_000);
    const { id } = await terminalSession(r);
    rmSync(tree, { recursive: true });
    const res = await r.post(`/api/sessions/${id}/messages`, { prompt: "go on" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain(tree);
  });
});

describe("importing terminal sessions", () => {
  test("a transcript in a workspace becomes a terminal session, idle, its events read on first request", async () => {
    const t = new FakeTranscripts();
    const r = runner(t);
    const old = new Date(Date.now() - 5 * 60_000).toISOString();
    t.write("term-1", workPath(r), [user("list the files", old), toolUse("t1"), toolResult("t1"), assistant("a.txt")], Date.now() - 5 * 60_000, { customTitle: "Files" });
    const session = await terminalSession(r);
    expect(session).toMatchObject({ claudeSessionId: "term-1", workspace: "work", cwd: workPath(r), title: "Files", source: "terminal", status: "idle", lastSeq: 0 });
    const readsBefore = t.reads;
    // Not read until asked for.
    await Bun.sleep(100);
    expect(t.reads).toBe(readsBefore);
    const events = await eventsFrom(r, session.id);
    expect(kinds(events)).toEqual(["user", "tool_use", "tool_result", "assistant_text", "result"]);
    expect(events[0]).toMatchObject({ seq: 1, text: "list the files", ts: old });
    // Asked again: the same events, nothing stored twice.
    expect(await eventsFrom(r, session.id)).toEqual(events);
    await Bun.sleep(100);
    expect((await sessionsOf(r)).filter((s) => s.claudeSessionId === "term-1")).toHaveLength(1);
    expect(await eventsFrom(r, session.id)).toEqual(events);
  });

  test("only the last 30 days, at most 50 per workspace", async () => {
    const t = new FakeTranscripts();
    const r = runner(t);
    const now = Date.now();
    t.write("too-old", workPath(r), [user("old")], now - MAX_AGE_MS - 60_000);
    for (let i = 0; i < MAX_PER_WORKSPACE + 5; i++) t.write(`recent-${i}`, workPath(r), [user(`task ${i}`)], now - 60_000 - i * 1000);
    await until("50 sessions", async () => ((await sessionsOf(r)).length === MAX_PER_WORKSPACE ? true : undefined));
    await Bun.sleep(100);
    const ids = (await sessionsOf(r)).map((s) => s.claudeSessionId);
    expect(ids).toHaveLength(MAX_PER_WORKSPACE);
    expect(ids).not.toContain("too-old");
    expect(ids).toContain("recent-0");
    expect(ids).not.toContain(`recent-${MAX_PER_WORKSPACE + 4}`);
  });

  test("keeps its id across a restart, and is never imported twice", async () => {
    const t = new FakeTranscripts();
    const first = runner(t);
    t.write("term-1", workPath(first), [user("hello")], Date.now() - 5 * 60_000);
    const session = await terminalSession(first);
    await first.stop();
    runners.splice(runners.indexOf(first), 1);
    const second = runner(t, { dir: first.dir });
    await Bun.sleep(100);
    const sessions = await sessionsOf(second);
    expect(sessions.map((s) => [s.id, s.claudeSessionId, s.source])).toEqual([[session.id, "term-1", "terminal"]]);
  });

  test("the runner's own sessions are never imported, and their turns are not stored twice", async () => {
    const t = new FakeTranscripts();
    const r = runner(t, { driver: writingDriver(t) });
    const socket = await socketOf(r);
    const session = await r.startSession("mine");
    await settled(socket, session.id);
    await Bun.sleep(150);
    const sessions = await sessionsOf(r);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ id: session.id, source: "cleat", status: "idle", lastSeq: 3 });
    expect(kinds(await eventsFrom(r, session.id))).toEqual(["user", "assistant_text", "result"]);
  });

  test("sessions stored before `source` existed read as the runner's own", async () => {
    const t = new FakeTranscripts();
    const first = runner(t);
    const session = await first.startSession("older");
    await first.stop();
    runners.splice(runners.indexOf(first), 1);
    const file = join(first.config.dataDir, "sessions.json");
    const stored = (JSON.parse(readFileSync(file, "utf8")) as SessionMeta[]).map(({ source: _, ...s }) => s);
    writeFileSync(file, JSON.stringify(stored));
    const second = runner(t, { dir: first.dir });
    expect((await sessionsOf(second)).find((s) => s.id === session.id)?.source).toBe("cleat");
  });
});

describe("live transcripts", () => {
  test("a runner session continued elsewhere streams the new entries, running, then idle after the last assistant entry", async () => {
    const t = new FakeTranscripts();
    const r = runner(t, { driver: writingDriver(t) });
    const socket = await socketOf(r);
    const session = await r.startSession("start here");
    const done = await settled(socket, session.id);
    const claudeId = (done as { session: SessionMeta }).session.claudeSessionId!;
    await Bun.sleep(100);
    const before = socket.messages.length;
    // The terminal's turn: the prompt first, the answer a little later.
    t.write(claudeId, workPath(r), [user("from terminal")]);
    await socket.waitFor((m) => m.type === "session" && m.session.id === session.id && m.session.status === "running" && m.session.lastSeq === 4);
    await Bun.sleep(SYNC.idleMs * 2);
    // Its last entry is the person's: still running, a turn from the terminal.
    expect((await sessionsOf(r))[0]).toMatchObject({ status: "running", terminalTurn: true });
    t.write(claudeId, workPath(r), [assistant("from terminal too")]);
    await socket.waitFor((m) => m.type === "session" && m.session.id === session.id && m.session.status === "idle" && m.session.lastSeq === 6);
    expect((await sessionsOf(r))[0]!.terminalTurn).toBeUndefined();
    const events = (await eventsFrom(r, session.id)).slice(3);
    expect(events.map((e) => [e.seq, e.kind])).toEqual([[4, "user"], [5, "assistant_text"], [6, "result"]]);
    expect(events[0]).toMatchObject({ text: "from terminal" });
    // The socket said running before the first new event's session update said anything else.
    const later = socket.messages.slice(before).flatMap((m) => (m.type === "session" && m.session.id === session.id ? [m.session.status] : []));
    expect(later[0]).toBe("running");
  });

  test("a session waiting on a tool stays running until the turn ends (D0103)", async () => {
    const t = new FakeTranscripts();
    const r = runner(t);
    t.write("term-1", workPath(r), [user("hello")], Date.now() - 5 * 60_000);
    const { id } = await terminalSession(r);
    const status = async () => (await sessionsOf(r)).find((s) => s.id === id)!.status;
    t.write("term-1", workPath(r), [user("build it"), toolUse("t1")]);
    await until("running", async () => ((await status()) === "running" ? true : undefined));
    await Bun.sleep(SYNC.idleMs * 4);
    expect(await status()).toBe("running");
    t.write("term-1", workPath(r), [toolResult("t1"), assistant("built")]);
    await until("idle", async () => ((await status()) === "idle" ? true : undefined));
  });

  test("a slash command or an interrupt in the terminal ends the turn without a reply", async () => {
    const t = new FakeTranscripts();
    const r = runner(t);
    t.write("term-1", workPath(r), [user("hello")], Date.now() - 5 * 60_000);
    const { id } = await terminalSession(r);
    const status = async () => (await sessionsOf(r)).find((s) => s.id === id)!.status;
    const caveat = user("<local-command-caveat>Caveat: ...</local-command-caveat>");
    const name = user("<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>");
    t.write("term-1", workPath(r), [caveat, name, user("<local-command-stdout>Compacted</local-command-stdout>")]);
    await until("running", async () => ((await status()) === "running" ? true : undefined));
    await until("idle", async () => ((await status()) === "idle" ? true : undefined));
    const stop = base("user", { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] });
    t.write("term-1", workPath(r), [user("build it"), toolUse("t1"), stop]);
    await until("running again", async () => ((await status()) === "running" ? true : undefined));
    await until("idle again", async () => ((await status()) === "idle" ? true : undefined));
  });

  describe("notifications (D0108)", () => {
    const notesOf = async (r: TestRunner) => ((await (await r.get("/api/notifications")).json()) as NotificationsResponse).notifications;
    /** A terminal session that has been imported, and its status. */
    async function imported(t: FakeTranscripts) {
      const r = runner(t);
      t.write("term-1", workPath(r), [user("hello")], Date.now() - 5 * 60_000);
      const { id } = await terminalSession(r);
      // From the socket, which hears every status: asked for, a "running" of idleMs can come and go between two answers.
      const { messages } = await socketOf(r);
      let seen = messages.length;
      const reach = (wanted: string) =>
        until(wanted, () => {
          const at = messages.findIndex((m, i) => i >= seen && m.type === "session" && m.session.id === id && m.session.status === wanted);
          if (at < 0) return undefined;
          seen = at + 1;
          return true;
        });
      return { r, id, reach };
    }

    test("a turn that ends is notified once, when the session goes idle, and not while a tool runs", async () => {
      const t = new FakeTranscripts();
      const { r, id, reach } = await imported(t);
      const socket = await socketOf(r);
      t.write("term-1", workPath(r), [user("build it"), toolUse("t1")]);
      await reach("running");
      await Bun.sleep(SYNC.idleMs * 2);
      expect(await notesOf(r)).toEqual([]);
      t.write("term-1", workPath(r), [toolResult("t1"), assistant("Built.\nAll green.")]);
      await socket.waitFor((m) => m.type === "notification" && m.notification.sessionId === id);
      await Bun.sleep(SYNC.idleMs * 2);
      expect(await notesOf(r)).toMatchObject([{ kind: "finished", sessionId: id, title: "hello", body: "Built. All green." }]);
    });

    test("a usage limit or an API error is notified as one that didn't finish", async () => {
      const t = new FakeTranscripts();
      const { r, id, reach } = await imported(t);
      const limit = base("assistant", { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "You've hit your 5-hour limit" }], stop_reason: "stop_sequence" });
      t.write("term-1", workPath(r), [user("go on"), limit]);
      await reach("running");
      await reach("idle");
      const [note] = await until("a notification", async () => ((await notesOf(r)).length ? notesOf(r) : undefined));
      expect(note).toMatchObject({ kind: "error", sessionId: id });
    });

    test("what Claude Code writes when a conversation is resumed with nothing to answer is no message", async () => {
      const t = new FakeTranscripts();
      const { r, id, reach } = await imported(t);
      const nothing = base("assistant", { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "No response requested." }], stop_reason: "stop_sequence" });
      t.write("term-1", workPath(r), [nothing, user("go on"), assistant("On it.")]);
      await reach("running");
      await reach("idle");
      const { events } = (await (await r.get(`/api/sessions/${id}/events`)).json()) as { events: { kind: string; text?: string }[] };
      expect(events.some((e) => e.text === "No response requested.")).toBe(false);
      expect(events.slice(-3).map((e) => e.kind)).toEqual(["user", "assistant_text", "result"]);
    });

    test("a turn that ended while the runner was off, or without an end, is not notified", async () => {
      const t = new FakeTranscripts();
      const { r, reach } = await imported(t);
      const old = base("assistant", { role: "assistant", content: [{ type: "text", text: "long ago" }], stop_reason: "end_turn" }, new Date(Date.now() - 10 * 60_000).toISOString());
      for (const last of [old, assistant("cut off", false)]) {
        t.write("term-1", workPath(r), [user("again"), last]);
        await reach("running");
        await reach("idle");
      }
      await Bun.sleep(SYNC.idleMs);
      expect(await notesOf(r)).toEqual([]);
    });

    test("the runner's own turn is notified once, not again from its transcript", async () => {
      const t = new FakeTranscripts();
      const r = runner(t, { driver: writingDriver(t) });
      const socket = await socketOf(r);
      const session = await r.startSession("start here");
      await settled(socket, session.id);
      await Bun.sleep(SYNC.idleMs * 3);
      expect(await notesOf(r)).toHaveLength(1);
    });
  });

  test("a terminal session that was read shows its new turns", async () => {
    const t = new FakeTranscripts();
    const r = runner(t);
    const socket = await socketOf(r);
    t.write("term-1", workPath(r), [user("one"), assistant("1")], Date.now() - 5 * 60_000);
    const session = await terminalSession(r);
    expect(await eventsFrom(r, session.id)).toHaveLength(3);
    t.write("term-1", workPath(r), [user("two"), assistant("2")]);
    await socket.waitFor((m) => m.type === "session" && m.session.id === session.id && m.session.status === "idle" && m.session.lastSeq === 6);
    expect(kinds(await eventsFrom(r, session.id))).toEqual(["user", "assistant_text", "result", "user", "assistant_text", "result"]);
  });
});

describe("replying to a session open in a terminal", () => {
  test("409 while another process wrote to it in the last two minutes, unless force: true", async () => {
    const t = new FakeTranscripts();
    const r = runner(t, { driver: writingDriver(t) });
    const socket = await socketOf(r);
    t.write("term-1", workPath(r), [user("in the terminal"), assistant("yes")]);
    const session = await terminalSession(r);
    const refused = await r.post(`/api/sessions/${session.id}/messages`, { prompt: "from cleat" });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe(OPEN_IN_TERMINAL);
    expect(OPEN_IN_TERMINAL).toContain("it looks open in a terminal");
    // Nothing was stored for the refused reply, but the history was read so a reply follows it.
    expect(kinds(await eventsFrom(r, session.id))).toEqual(["user", "assistant_text", "result"]);
    expect((await r.post(`/api/sessions/${session.id}/messages`, { prompt: "from cleat", force: "yes" })).status).toBe(400);
    const forced = await r.post(`/api/sessions/${session.id}/messages`, { prompt: "from cleat", force: true });
    expect(forced.status).toBe(202);
    // The runner's own turn is no terminal turn.
    expect(((await forced.json()) as { session: SessionMeta }).session.terminalTurn).toBeUndefined();
    await socket.waitFor((m) => m.type === "session" && m.session.id === session.id && m.session.status === "idle" && m.session.lastSeq === 6);
    // The runner's own turn is no other process: the next reply needs no force, and nothing was stored twice.
    await Bun.sleep(100);
    expect((await r.post(`/api/sessions/${session.id}/messages`, { prompt: "again" })).status).toBe(202);
    await socket.waitFor((m) => m.type === "session" && m.session.id === session.id && m.session.status === "idle" && m.session.lastSeq === 9);
    expect(kinds(await eventsFrom(r, session.id))).toEqual(["user", "assistant_text", "result", "user", "assistant_text", "result", "user", "assistant_text", "result"]);
  });

  test("a transcript last written more than two minutes ago takes a reply without force", async () => {
    const t = new FakeTranscripts();
    const r = runner(t, { driver: writingDriver(t) });
    t.write("term-1", workPath(r), [user("earlier"), assistant("yes")], Date.now() - OPEN_MS - 10_000);
    const session = await terminalSession(r);
    expect((await r.post(`/api/sessions/${session.id}/messages`, { prompt: "now" })).status).toBe(202);
  });

  test("a reply to a runner turn still running is queued for it, force or not (D0117)", async () => {
    const t = new FakeTranscripts();
    const stuck: AgentDriver = {
      async *run(input) {
        yield { type: "session_id", id: "claude-stuck" };
        await new Promise<void>((resolve) => input.signal.addEventListener("abort", () => resolve()));
      },
    };
    const r = runner(t, { driver: stuck });
    const session = await r.startSession("long");
    const res = await r.post(`/api/sessions/${session.id}/messages`, { prompt: "more", force: true });
    expect(res.status).toBe(202);
    expect(((await res.json()) as { session: SessionMeta }).session).toMatchObject({ status: "running", queued: [{ text: "more" }] });
  });

  test("a reply while the runner's own turn is still closing (its result in) is not taken for a terminal's", async () => {
    const t = new FakeTranscripts();
    // The turn started "long ago" on the sync's clock, so its own writes are newer than its start by more than the slack.
    let clock = Date.now() - 60_000;
    let closing: () => void = () => {};
    const lingering: AgentDriver = {
      async *run(input) {
        const id = input.resume ?? "claude-linger";
        yield { type: "session_id", id };
        t.write(id, input.cwd, [user(input.prompt), assistant("ok")]);
        try {
          yield { type: "event", event: { kind: "result", ok: true, text: "ok" } };
        } finally {
          // As the SDK's query, it shuts Claude Code down after the result.
          await new Promise<void>((resolve) => (closing = resolve));
        }
      },
    };
    const r = testRunner({ driver: lingering, sync: { transcripts: t, ...SYNC, now: () => clock } });
    runners.push(r);
    const s = await socketOf(r);
    const session = await r.startSession("first");
    await settled(s, session.id);
    clock = Date.now();
    const res = await r.post(`/api/sessions/${session.id}/messages`, { prompt: "right away" });
    closing();
    expect(res.status).toBe(202);
  });
});

describe("a transcript that can't be read", () => {
  test("its events stay unread and a reply still resumes it, instead of failing the request", async () => {
    const t = new FakeTranscripts();
    const r = runner(t, { driver: writingDriver(t) });
    t.write("term-1", workPath(r), [user("hello"), assistant("hi")], Date.now() - OPEN_MS - 10_000);
    const session = await terminalSession(r);
    t.messages = async () => {
      throw new Error("unreadable");
    };
    t.info = async () => {
      throw new Error("unreadable");
    };
    const events = await r.get(`/api/sessions/${session.id}/events`);
    expect(events.status).toBe(200);
    expect(((await events.json()) as EventsResponse).events).toEqual([]);
    expect((await r.post(`/api/sessions/${session.id}/messages`, { prompt: "still there?" })).status).toBe(202);
  });
});

describe("a turn moved to the terminal (D0113)", () => {
  /** A turn that works until it is stopped. `hears`: its prompt reached the conversation before that. */
  const working = (t: FakeTranscripts, hears: boolean): AgentDriver => ({
    async *run(input) {
      const id = input.resume ?? "claude-moved";
      if (hears) t.write(id, input.cwd, [user(input.prompt)]);
      yield { type: "session_id", id };
      await new Promise((r) => input.interrupt!.addEventListener("abort", r, { once: true }));
      if (hears) t.write(id, input.cwd, [user("[Request interrupted by user]")]);
    },
  });
  async function move(hears: boolean) {
    const t = new FakeTranscripts();
    const got: Handover[] = [];
    const r = testRunner({
      sync: { transcripts: t, ...SYNC },
      driver: working(t, hears),
      holders: { of: async () => null, release: async () => true, handOver: async (c) => (got.push(c), t.write(c.claudeSessionId, c.cwd, [user("moved")]), null) },
    });
    runners.push(r);
    t.write("claude-moved", workPath(r), [user("long ago"), assistant("yes")], Date.now() - 60_000);
    const { id } = await r.startSession("build it");
    const now = async () => (await sessionsOf(r)).find((s) => s.id === id)!;
    await until("the conversation", async () => ((await now()).claudeSessionId ? true : undefined));
    const res = await r.post(`/api/sessions/${id}/handover`, {});
    expect(res.status).toBe(200);
    return { t, r, id, now, got };
  }

  test("what it does there is stored after the stop, once, until it ends", async () => {
    const { t, r, id, now, got } = await move(true);
    expect(got[0]!.unheard).toBeUndefined();
    expect(await now()).toMatchObject({ status: "running", terminalTurn: true });
    t.write("claude-moved", workPath(r), [assistant("Built.")]);
    await until("the end", async () => ((await now()).status === "idle" ? true : undefined));
    const { events } = (await (await r.get(`/api/sessions/${id}/events`)).json()) as EventsResponse;
    expect(events.map((e) => ("text" in e && e.text) || e.kind)).toEqual(["build it", "stopped", "moved", "Built.", "Built."]);
  });

  test("a message the turn was stopped before hearing goes along", async () => {
    expect((await move(false)).got[0]!.unheard).toBe("build it");
  });
});

describe("task notifications in a transcript (D0124)", () => {
  const note = (fields: string) => `<task-notification>\n${fields}\n</task-notification>`;

  test("are the task_ended event a turn gives: agent, shell and workflow, each status", () => {
    expect(taskEndOf(note('<task-id>b1</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<status>failed</status>\n<summary>Background command "Sleep 12s,  print" failed with exit code 4</summary>'))).toEqual({
      kind: "task_ended",
      taskId: "b1",
      toolUseId: "toolu_1",
      description: "Sleep 12s, print",
      type: "shell",
      status: "failed",
    });
    expect(taskEndOf(note('<task-id>a1</task-id>\n<status>completed</status>\n<summary>Agent "Reply purple heron" finished</summary>\n<result>...</result>'))).toEqual({
      kind: "task_ended",
      taskId: "a1",
      description: "Reply purple heron",
      status: "completed",
    });
    expect(taskEndOf(note("<task-id>a2</task-id><status>killed</status><summary>Agent stopped</summary>"))).toMatchObject({ description: "An agent", status: "stopped" });
    expect(taskEndOf(note('<task-id>w1</task-id><status>stopped</status><summary>Workflow "review" stopped</summary>'))).toMatchObject({ type: "workflow", status: "stopped" });
  });

  test("a watcher's note, an unknown status and any other text are not", () => {
    expect(taskEndOf(note('<task-id>m1</task-id><status>completed</status><summary>Monitor "log" fired</summary>'))).toBeNull();
    expect(taskEndOf(note('<task-id>a1</task-id><status>paused</status><summary>Agent "x" paused</summary>'))).toBeNull();
    expect(taskEndOf("Agent finished")).toBeNull();
  });

  test("a subagent's hand-back, as Claude Code keeps it, is no message from the person", () => {
    expect(eventsOf(user('Another Claude session sent a message:\n<agent-message from="a1">\n[Subagent hand-back] The report follows:\n  purple heron\n</agent-message>'))).toEqual([]);
  });

  test("eventsOf gives it, and still nothing of the note's text", () => {
    const m = user(note('<task-id>b1</task-id><status>completed</status><summary>Background command "npm test" completed</summary>'));
    expect(eventsOf(m)).toEqual([{ kind: "task_ended", taskId: "b1", description: "npm test", type: "shell", status: "completed" }]);
  });
});

describe("a turn whose Claude Code outlives the runner (D0124)", () => {
  const children: ChildProcess[] = [];
  afterEach(() => {
    for (const c of children.splice(0)) c.kill("SIGKILL");
  });

  /**
   * A driver whose turn runs in a real process named claude (a link to sleep) and writes to the
   * transcript as it goes, reporting each message written. Stopping the runner leaves the process be,
   * as the runner going away without a word does.
   */
  function outliving(t: FakeTranscripts, bin: string, said: { key: string }): AgentDriver {
    return {
      async *run(input) {
        const child = spawn(bin, ["60"], { stdio: "ignore" });
        children.push(child);
        input.process?.(child.pid!);
        yield { type: "session_id", id: "claude-orphan" };
        const asked = user(input.prompt);
        const call = toolUse("t1");
        t.write("claude-orphan", input.cwd, [asked, call]);
        yield { type: "written", key: asked.uuid };
        yield { type: "event", event: { kind: "tool_use", toolUseId: "t1", name: "Bash", input: { command: "ls" } } };
        yield { type: "written", key: call.uuid };
        yield { type: "agents", agents: [{ id: "a1", description: "Research" }, { id: "b1", description: "npm test", type: "shell" }] };
        said.key = call.uuid;
        await new Promise((r) => input.signal.addEventListener("abort", r, { once: true }));
      },
    };
  }

  /** A script named claude that sleeps (a link to sleep won't do: a multicall coreutils picks its tool by that name). */
  function fakeClaude(path: string): void {
    writeFileSync(path, '#!/bin/sh\nsleep "$1"\n');
    chmodSync(path, 0o755);
  }

  async function adopted() {
    const t = new FakeTranscripts();
    const dir = mkdtempSync(join(tmpdir(), "cleat-orphan-"));
    mkdirSync(join(dir, "bin"));
    fakeClaude(join(dir, "bin", "claude"));
    const said = { key: "" };
    const first = testRunner({ dir, sync: { transcripts: t, ...SYNC }, driver: outliving(t, join(dir, "bin", "claude"), said) });
    const { id } = await first.startSession("build it");
    await until("the call", async () => (said.key ? true : undefined));
    await until("the agents", async () => ((await sessionsOf(first)).find((s) => s.id === id)?.agents?.length ? true : undefined));
    await first.stop();
    // Claude Code goes on without the runner: the call's result, a shell's end, and more work.
    t.write("claude-orphan", workPath(first), [
      toolResult("t1"),
      user(`<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed</summary>\n</task-notification>`),
      assistant("Tests pass; the agent still researches."),
    ]);
    const r = runner(t, { dir });
    const now = async () => (await sessionsOf(r)).find((s) => s.id === id)!;
    return { t, r, id, now, child: children.at(-1)! };
  }

  test("goes on running, stores only what came after, and ends when its process does", async () => {
    const { r, id, now, child } = await adopted();
    expect(await now()).toMatchObject({ status: "running" });
    await until("what it wrote since", async () => ((await eventsFrom(r, id)).some((e) => e.kind === "task_ended") ? true : undefined));
    // Quiet for longer than a terminal's turn may be: it is still at work while its process runs.
    await Bun.sleep(SYNC.idleMs * 3);
    const running = await now();
    expect(running.status).toBe("running");
    expect(running.terminalTurn).toBeUndefined();
    expect(running.agents).toEqual([{ id: "a1", description: "Research" }]);
    // The model's stop isn't the turn's end while its agent works: no result yet.
    expect((await eventsFrom(r, id)).map((e) => e.kind)).toEqual(["user", "tool_use", "tool_result", "task_ended", "assistant_text"]);
    expect((await eventsFrom(r, id)).some((e) => e.kind === "error")).toBe(false);
    child.kill("SIGKILL");
    await until("the end", async () => ((await now()).status === "idle" ? true : undefined));
    const events = await eventsFrom(r, id);
    expect(events.at(-2)).toMatchObject({ kind: "task_ended", taskId: "a1", status: "cut_off" });
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true, text: "Tests pass; the agent still researches." });
    expect((await now()).agents).toBeUndefined();
  });

  test("a reply waits for force, which ends the process first; Stop ends it too", async () => {
    const { r, id, now, child } = await adopted();
    const refused = await r.post(`/api/sessions/${id}/messages`, { prompt: "and now?" });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe(STILL_AT_WORK);
    const stop = await r.post(`/api/sessions/${id}/stop`, {});
    expect(stop.status).toBe(200);
    expect(child.signalCode ?? (await new Promise<NodeJS.Signals | null>((res) => child.once("exit", (_c, s) => res(s))))).toBe("SIGTERM");
    expect(await now()).toMatchObject({ status: "idle" });
    expect((await eventsFrom(r, id)).at(-1)!.kind).toBe("stopped");
  });

  test("a process that ended with the runner is not adopted: the turn failed, as before", async () => {
    const t = new FakeTranscripts();
    const dir = mkdtempSync(join(tmpdir(), "cleat-orphan-"));
    mkdirSync(join(dir, "bin"));
    fakeClaude(join(dir, "bin", "claude"));
    const said = { key: "" };
    const first = testRunner({ dir, sync: { transcripts: t, ...SYNC }, driver: outliving(t, join(dir, "bin", "claude"), said) });
    const { id } = await first.startSession("build it");
    await until("the call", async () => (said.key ? true : undefined));
    await first.stop();
    children.at(-1)!.kill("SIGKILL");
    await new Promise((res) => children.at(-1)!.once("exit", res));
    const r = runner(t, { dir });
    const s = (await sessionsOf(r)).find((x) => x.id === id)!;
    expect(s.status).toBe("error");
    const events = await eventsFrom(r, id);
    // Never the turn again from the transcript's start.
    expect(events.filter((e) => e.kind === "user")).toHaveLength(1);
    expect(events.filter((e) => e.kind === "tool_use")).toHaveLength(1);
  });
});

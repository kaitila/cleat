// Who else holds a Claude Code conversation (src/runner/held.ts, D0109), and what a reply does about it.
import { afterEach, describe, expect, test } from "bun:test";
import { turnError } from "../../src/runner/agent-claude";
import type { CommandRun } from "../../src/runner/agent-status";
import { claudeHolders, HANDED_OVER, handedOver, holderIn, type Handover, type Holder } from "../../src/runner/held";
import { NOT_HANDED_OVER, NOT_RUNNING, OPEN_IN_TERMINAL, STILL_AT_WORK, type SessionMeta } from "../../src/shared/protocol";
import { cutOffByRestart } from "../../src/shared/at-work";
import { testRunner, type TestRunner } from "./helpers";

const entry = (more: object) => ({ pid: 7, id: "5c9f4828", kind: "background", sessionId: "c1", status: "idle", state: "done", ...more });

describe("what claude agents --json says", () => {
  const of = (...list: unknown[]) => holderIn(JSON.stringify(list), "c1");
  test("a background session, at rest or at work", () => {
    expect(of(entry({ sessionId: "other" }), entry({}))).toEqual({ kind: "background", id: "5c9f4828", busy: false });
    expect(of(entry({ state: "blocked" }))?.busy).toBe(false);
    expect(of(entry({ status: "busy", state: "working" }))?.busy).toBe(true);
    expect(of(entry({ state: "working" }))?.busy).toBe(true);
    expect(of(entry({ status: undefined }))?.busy).toBe(true);
  });
  test("a terminal", () => expect(of(entry({ kind: "interactive", id: undefined }))).toEqual({ kind: "interactive", id: "", busy: false }));
  test("nobody: another conversation, no process, an id that is no id, or no list", () => {
    expect(of(entry({ sessionId: "c2" }), null)).toBeNull();
    expect(of(entry({ pid: undefined }))).toBeNull();
    expect(of(entry({ id: "--all" }))).toBeNull();
    expect(holderIn("{}", "c1")).toBeNull();
    expect(holderIn("oops", "c1")).toBeNull();
  });
  test("the commands it runs, and one that fails", async () => {
    const ran: string[][] = [];
    const run = (code: number) => async (cmd: string[]): Promise<CommandRun> => (ran.push(cmd), { cmd, code, stdout: JSON.stringify([entry({})]), stderr: "", ms: 1, timedOut: false, error: null });
    const ok = claudeHolders(run(0), () => "/claude", () => {});
    expect((await ok.of("c1"))?.id).toBe("5c9f4828");
    expect(await ok.release("5c9f4828")).toBe(true);
    expect(ran).toEqual([["/claude", "agents", "--json"], ["/claude", "stop", "5c9f4828"]]);
    const bad = claudeHolders(run(1), () => "/claude", () => {});
    expect(await bad.of("c1")).toBeNull();
    expect(await bad.release("5c9f4828")).toBe(false);
  });
});

describe("a reply to a conversation held elsewhere", () => {
  let r: TestRunner | null = null;
  afterEach(async () => {
    await r?.stop();
    r = null;
  });
  /** A finished session, then held by `holder`. */
  async function held(holder: Holder, lets = true) {
    const released: string[] = [];
    let now: Holder | null = null;
    const runner = (r = testRunner({ holders: { of: async () => now, release: async (id) => (released.push(id), lets), handOver: async () => null } }));
    const { id } = await runner.startSession("hello");
    const session = async () => ((await (await runner.get("/api/sessions")).json()) as { sessions: SessionMeta[] }).sessions.find((s) => s.id === id)!;
    while ((await session()).status !== "idle") await Bun.sleep(5);
    await Bun.sleep(20);
    now = holder;
    const { lastSeq } = await session();
    return {
      released,
      added: async () => (await session()).lastSeq - lastSeq,
      reply: async (more = {}) => {
        const res = await runner.post(`/api/sessions/${id}/messages`, { prompt: "go on", ...more });
        return { status: res.status, error: ((await res.json()) as { error?: string }).error };
      },
    };
  }

  test("a background session at rest is let go, and the reply goes in", async () => {
    const t = await held({ kind: "background", id: "b1", busy: false });
    expect((await t.reply()).status).toBe(202);
    expect(t.released).toEqual(["b1"]);
  });
  test("one at work is stopped only with force, and nothing is stored before", async () => {
    const t = await held({ kind: "background", id: "b1", busy: true });
    expect(await t.reply()).toEqual({ status: 409, error: STILL_AT_WORK });
    expect(t.released).toEqual([]);
    expect(await t.added()).toBe(0);
    expect((await t.reply({ force: true })).status).toBe(202);
    expect(t.released).toEqual(["b1"]);
  });
  test("one that doesn't let go: the reply is refused, with what to do", async () => {
    const t = await held({ kind: "background", id: "b1", busy: false }, false);
    const { status, error } = await t.reply();
    expect(status).toBe(409);
    expect(error).toContain("claude stop b1");
    expect(await t.added()).toBe(0);
  });
  test("a terminal at work needs force, and is never stopped", async () => {
    const t = await held({ kind: "interactive", id: "", busy: true });
    expect(await t.reply()).toEqual({ status: 409, error: OPEN_IN_TERMINAL });
    expect((await t.reply({ force: true })).status).toBe(202);
    expect(t.released).toEqual([]);
  });
});

test("a failed process's error is said once", () => {
  const own = "That session is running in the background (5c9f4828).";
  expect(turnError(`Claude Code process exited with code 1. stderr: Error: ${own}`, `Error: ${own}\n`)).toBe(own);
  expect(turnError("Claude Code process exited with code 1", `a warning\nError: ${own}`)).toBe(own);
  expect(turnError("Claude Code process exited with code 1", "killed")).toBe("Claude Code process exited with code 1\nkilled");
  expect(turnError("It broke: killed", "killed")).toBe("It broke: killed");
  expect(turnError("It broke", "")).toBe("It broke");
});

describe("moving a turn to the terminal (D0113)", () => {
  const says = (stdout: string, more: Partial<CommandRun> = {}): CommandRun => ({ cmd: [], code: 0, stdout, stderr: "", ms: 1, timedOut: false, error: null, ...more });
  /** What `claude` is run with, and where, when `agents --json --all` lists `jobs` and `--bg` says `bg`. */
  async function moved(jobs: object[] | null, bg = says("backgrounded · c1")) {
    const ran: string[][] = [];
    let at = "";
    const run = async (cmd: string[]) => (ran.push(cmd.slice(1)), cmd.includes("--all") && !jobs ? says("", { code: 1 }) : says(JSON.stringify(cmd.includes("--all") ? jobs : [])));
    const holders = claudeHolders(run, () => "/claude", () => {}, (cwd) => async (cmd) => ((at = cwd), ran.push(cmd.slice(1)), bg));
    const why = await holders.handOver({ claudeSessionId: "c1", cwd: "/work", title: "--fix it", permissionMode: "default" });
    return { why, at, start: ran.find((c) => c[0] === "--bg"), stopped: ran.filter((c) => c[0] === "stop").map((c) => c[1]) };
  }

  test("one the agent view doesn't know gets Cleat's mode and title, in its own folder", async () => {
    const t = await moved([entry({ sessionId: "other" })]);
    expect(t).toEqual({ why: null, at: "/work", start: ["--bg", "--resume", "c1", "--permission-mode", "manual", "--name=--fix it", HANDED_OVER], stopped: [] });
  });
  test("one it knows, or may know, gets no flag: a flag would start a copy", async () => {
    for (const jobs of [[entry({ pid: undefined })], null]) expect((await moved(jobs)).start).toEqual(["--bg", "--resume", "c1", HANDED_OVER]);
  });
  test("one something else still has open is left alone, and a copy that won't stop is named", async () => {
    const ran: string[][] = [];
    const list = (held: boolean) => says(JSON.stringify(held ? [entry({ kind: "interactive" })] : []));
    const go = (held: boolean, stops: number, bg: CommandRun) =>
      claudeHolders(async (cmd) => (ran.push(cmd.slice(1)), cmd[1] === "stop" ? says("", { code: stops }) : list(held)), () => "/claude", () => {}, () => async (cmd) => (ran.push(cmd.slice(1)), bg), 20).handOver({ claudeSessionId: "c1", cwd: "/work", title: "t", permissionMode: "auto" });
    expect(await go(true, 0, says(""))).toContain("something else has the session open");
    expect(ran.some((c) => c[0] === "--bg")).toBe(false);
    expect(await go(false, 1, says("so this started a copy as b8d571cb."))).toContain("claude stop b8d571cb");
  });
  test("a message the move kept from the agent goes with it", () => {
    expect(handedOver("and push it")).toEndWith("\n\nand push it");
    expect(handedOver()).toBe(HANDED_OVER);
  });
  test("a copy is stopped, and it is no success", async () => {
    const t = await moved([], says("note: session c1 is already running in the background, so this started a copy as b8d571cb. `claude attach c1` opens the original.\nbackgrounded · b8d571cb"));
    expect(t.why).toContain("open");
    expect(t.stopped).toEqual(["b8d571cb"]);
  });
  test("why Claude Code refused, in its words", async () => {
    expect((await moved([], says("", { code: 1, stderr: "Workspace not trusted. Run `claude` in /work once\nmore" }))).why).toBe("Workspace not trusted. Run `claude` in /work once");
    expect((await moved([], says("", { code: null, timedOut: true, ms: 30_000 }))).why).toBe("claude --bg timed out after 30 s");
  });

  let r: TestRunner | null = null;
  afterEach(async () => {
    await r?.stop();
    r = null;
  });
  async function atWork(prompt: string, handOver: (c: Handover) => Promise<string | null>, agent?: string) {
    const runner = (r = testRunner({ ...(agent ? { agent } : {}), holders: { of: async () => null, release: async () => true, handOver } }));
    const { id } = await runner.startSession(prompt);
    const session = async () => ((await (await runner.get("/api/sessions")).json()) as { sessions: SessionMeta[] }).sessions.find((s) => s.id === id)!;
    const until = async (ok: (s: SessionMeta) => boolean) => {
      while (!ok(await session())) await Bun.sleep(5);
    };
    await until((s) => s.claudeSessionId !== null);
    const kinds = async () => ((await (await runner.get(`/api/sessions/${id}/events`)).json()) as { events: { kind: string }[] }).events.map((e) => e.kind);
    const post = async (path: string, body = {}) => {
      const res = await runner.post(`/api/sessions/${id}/${path}`, body);
      return { status: res.status, body: (await res.json()) as { session?: SessionMeta; error?: string } };
    };
    return { session, until, kinds, post };
  }

  test("it is stopped here, goes on there, and shows running as a terminal's turn; no reply goes in meanwhile", async () => {
    const got: Handover[] = [];
    const during: number[] = [];
    let atRisk: boolean | undefined;
    const t = await atWork("count slowly", async (c) => {
      got.push(c);
      // Nothing gets in between, and a restart of the runner now would cut it off.
      for (const [path, body] of [["messages", { prompt: "and?", force: true }], ["delete", {}], ["fork", {}], ["handover", {}]] as const) during.push((await t.post(path, body)).status);
      atRisk = cutOffByRestart(await t.session());
      return null;
    });
    const { status, body } = await t.post("handover");
    expect(status).toBe(200);
    expect(body.session).toMatchObject({ status: "running", terminalTurn: true });
    expect(got).toEqual([{ claudeSessionId: body.session!.claudeSessionId!, cwd: body.session!.cwd, title: "count slowly", permissionMode: "auto" }]);
    expect(during).toEqual([409, 409, 409, 409]);
    expect(atRisk).toBe(true);
    expect((await t.kinds()).at(-1)).toBe("stopped");
    // There already: nothing here to move.
    expect(await t.post("handover")).toEqual({ status: 409, body: { error: NOT_RUNNING } });
  });
  test("an open approval is denied first: it is asked again there", async () => {
    const t = await atWork("needs approval", async () => null);
    await t.until((s) => s.status === "waiting_approval");
    expect((await t.post("handover")).status).toBe(200);
    expect((await t.kinds()).slice(-2)).toEqual(["approval_resolved", "stopped"]);
  });
  test("Claude Code doesn't take it: the session is stopped, says why, and takes a reply", async () => {
    const t = await atWork("count slowly", async () => "Workspace not trusted.");
    const { status, body } = await t.post("handover");
    expect(status).toBe(500);
    expect(body.error).toContain("Workspace not trusted.");
    expect((await t.session()).status).toBe("idle");
    expect((await t.post("messages", { prompt: "go on" })).status).toBe(202);
  });
  test("a finished session and a Codex one are not moved", async () => {
    const none = async () => {
      throw new Error("nothing to move");
    };
    const t = await atWork("hello", none);
    await t.until((s) => s.status === "idle");
    await Bun.sleep(20);
    expect(await t.post("handover")).toEqual({ status: 409, body: { error: NOT_RUNNING } });
    await r!.stop();
    const codex = await atWork("count slowly", none, "codex");
    expect(await codex.post("handover")).toEqual({ status: 409, body: { error: NOT_HANDED_OVER } });
  });
});

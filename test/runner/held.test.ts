// Who else holds a Claude Code conversation (src/runner/held.ts, D0109), and what a reply does about it.
import { afterEach, describe, expect, test } from "bun:test";
import { turnError } from "../../src/runner/agent-claude";
import type { CommandRun } from "../../src/runner/agent-status";
import { claudeHolders, holderIn, type Holder } from "../../src/runner/held";
import { OPEN_IN_TERMINAL, STILL_AT_WORK, type SessionMeta } from "../../src/shared/protocol";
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
    const runner = (r = testRunner({ holders: { of: async () => now, release: async (id) => (released.push(id), lets) } }));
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

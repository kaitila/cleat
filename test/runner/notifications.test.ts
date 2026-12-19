// Notifications: what the runner records for the dock's peeks, how it pushes them on the WebSocket,
// and GET /api/notifications.
import { afterAll, describe, expect, test } from "bun:test";
import type { NotificationsResponse, ServerMessage, SessionEvent } from "../../src/shared/protocol";
import type { AgentDriver } from "../../src/runner/agent";
import { FAKE_ERROR, fakeDecided, fakeReply } from "../../src/runner/agent-fake";
import { approvalBody, bodyOf, KEEP_NOTIFICATIONS, failureBody, NO_TEXT, Notifications, toolSummary } from "../../src/runner/notifications";
import { NO_RESULT } from "../../src/runner/sessions";
import { connect, settled, testRunner, type Socket, type TestRunner } from "./helpers";

async function notes(runner: TestRunner, query = ""): Promise<NotificationsResponse> {
  const res = await runner.get(`/api/notifications${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as NotificationsResponse;
}

describe("the notification log", () => {
  test("seq starts at 1 and `after` returns the higher ones, oldest first", () => {
    const log = new Notifications();
    expect(log.after(0)).toEqual({ notifications: [], latest: 0 });
    const first = log.add({ kind: "finished", sessionId: "s1", title: "one", body: "done" });
    log.add({ kind: "error", sessionId: "s2", title: "two", body: "bad" });
    expect(first).toMatchObject({ seq: 1, kind: "finished", sessionId: "s1", title: "one", body: "done" });
    expect(new Date(first.ts).toISOString()).toBe(first.ts);
    expect(log.after(0).notifications.map((n) => n.seq)).toEqual([1, 2]);
    expect(log.after(1)).toMatchObject({ notifications: [{ seq: 2, title: "two" }], latest: 2 });
    expect(log.after(2)).toEqual({ notifications: [], latest: 2 });
    expect(log.after(99)).toEqual({ notifications: [], latest: 2 });
  });

  test("each one is handed to onAdd as it is recorded, as stored", () => {
    const pushed: unknown[] = [];
    const log = new Notifications((n) => pushed.push(n));
    const first = log.add({ kind: "finished", sessionId: "s1", title: "one", body: "done" });
    const second = log.add({ kind: "needs_approval", sessionId: "s2", title: "two", body: "Bash: ls" });
    expect(pushed).toEqual([first, second]);
    expect(log.after(0).notifications).toEqual([first, second]);
  });

  test("only the newest 200 are kept, and seq goes on", () => {
    const log = new Notifications();
    for (let i = 1; i <= KEEP_NOTIFICATIONS + 5; i++) log.add({ kind: "finished", sessionId: "s", title: "t", body: String(i) });
    const { notifications, latest } = log.after(0);
    expect(latest).toBe(205);
    expect(notifications).toHaveLength(200);
    expect(notifications[0]!.seq).toBe(6);
    expect(notifications.at(-1)).toMatchObject({ seq: 205, body: "205" });
  });

  test("a body is one line of at most 140 characters", () => {
    expect(bodyOf("  two\n\nlines\there ")).toBe("two lines here");
    expect(bodyOf("x".repeat(300))).toHaveLength(140);
    expect(bodyOf("")).toBe("");
  });

  test("an approval's body is the pages' short question: nothing can be allowed from it", () => {
    expect(approvalBody("Bash", { command: "git push origin" })).toBe("Allow git push?");
    expect(approvalBody("Bash", { command: "git  push\n origin" })).toBe("Allow git push and origin?");
    expect(approvalBody("Write", { file_path: "/w/a.txt", content: "long" })).toBe("Let it write a.txt?");
    expect(approvalBody("Write", { file_path: "/w/a.txt", content: "long" }, "/else")).toBe("Let it write a.txt, outside its folder?");
    expect(approvalBody("NotebookEdit", { notebook_path: "/w/n.ipynb" })).toBe("Let it edit n.ipynb?");
    expect(approvalBody("WebFetch", { url: "https://example.com" })).toBe("Let it open example.com?");
    expect(approvalBody("Odd", undefined)).toBe("Allow Odd?");
    expect(approvalBody("Bash", { command: "y".repeat(400) })).toBe("Allow this command?");
    expect(toolSummary("Other", "plain  text")).toBe("plain text");
  });
});

describe("what the runner records", () => {
  const runner = testRunner();
  afterAll(() => runner.stop());

  test("nothing before the first turn ends", async () => {
    expect(await notes(runner)).toEqual({ notifications: [], latest: 0 });
  });

  test("a finished turn: `finished`, titled as the session, with the start of the final text", async () => {
    const socket = await connect(runner);
    const prompt = `summarise this\n${"long ".repeat(60)}`;
    const session = await runner.startSession(prompt);
    await settled(socket, session.id);
    const { notifications, latest } = await notes(runner);
    expect(latest).toBe(1);
    expect(notifications).toHaveLength(1);
    const n = notifications[0]!;
    expect(n).toMatchObject({ seq: 1, kind: "finished", sessionId: session.id, title: "summarise this" });
    expect(n.body).toBe(fakeReply(prompt).replace(/\s+/g, " ").trim().slice(0, 140));
    expect(n.body).toHaveLength(140);
    expect(new Date(n.ts).toISOString()).toBe(n.ts);
    socket.close();
  });

  test("an approval that opens: `needs_approval` at once, then `finished` when its turn ends", async () => {
    const socket = await connect(runner);
    const session = await runner.startSession("this needs approval");
    const ask = (await socket.waitFor((m) => m.type === "event" && m.sessionId === session.id && m.event.kind === "approval_request")) as { event: Extract<SessionEvent, { kind: "approval_request" }> };
    const open = await notes(runner, "?after=1");
    expect(open.latest).toBe(2);
    expect(open.notifications).toEqual([
      { seq: 2, ts: expect.any(String), kind: "needs_approval", sessionId: session.id, title: "this needs approval", body: "Let it write fake.txt?" },
    ]);
    await runner.post(`/api/sessions/${session.id}/approvals/${ask.event.approvalId}`, { decision: "allow" });
    await settled(socket, session.id);
    const done = await notes(runner, "?after=2");
    expect(done).toMatchObject({ latest: 3, notifications: [{ seq: 3, kind: "finished", sessionId: session.id, body: fakeDecided("allow") }] });
    socket.close();
  });

  test("a failed turn: `error` with the message", async () => {
    const socket = await connect(runner);
    const session = await runner.startSession("please fail");
    await settled(socket, session.id);
    const { notifications, latest } = await notes(runner, "?after=3");
    expect(latest).toBe(4);
    expect(notifications).toMatchObject([{ seq: 4, kind: "error", sessionId: session.id, title: "please fail", body: failureBody(FAKE_ERROR) }]);
    socket.close();
  });

  test("`after` filters, and anything but a whole number is refused", async () => {
    expect((await notes(runner)).notifications.map((n) => n.seq)).toEqual([1, 2, 3, 4]);
    expect((await notes(runner, "?after=0")).notifications).toHaveLength(4);
    expect(await notes(runner, "?after=4")).toEqual({ notifications: [], latest: 4 });
    expect(await notes(runner, "?after=4000")).toEqual({ notifications: [], latest: 4 });
    for (const bad of ["-1", "1.5", "abc", ""]) {
      const res = await runner.get(`/api/notifications?after=${bad}`);
      expect(`${bad}: ${res.status}`).toBe(`${bad}: 400`);
    }
  });

  test("the route passes the same guard as the others", async () => {
    const res = await fetch(`${runner.url}/api/notifications`, { headers: { origin: "http://evil.test" } });
    expect(res.status).toBe(403);
  });
});

describe("pushed on the WebSocket", () => {
  const runner = testRunner();
  afterAll(() => runner.stop());
  const pushedTo = (socket: Socket) => socket.messages.flatMap((m) => (m.type === "notification" ? [m.notification] : []));

  test("a finished turn is pushed once, the same notification the polling route returns", async () => {
    const socket = await connect(runner);
    const session = await runner.startSession("say hello");
    const message = await socket.waitFor((m) => m.type === "notification" && m.notification.sessionId === session.id);
    expect(message).toEqual({ type: "notification", notification: { seq: 1, ts: expect.any(String), kind: "finished", sessionId: session.id, title: "say hello", body: fakeReply("say hello") } });
    expect((await notes(runner)).notifications).toEqual(pushedTo(socket));
    socket.close();
  });

  test("an approval is pushed after the session says it waits, and the end of the turn after it is idle", async () => {
    const socket = await connect(runner);
    const session = await runner.startSession("this needs approval");
    await socket.waitFor((m) => m.type === "notification" && m.notification.kind === "needs_approval");
    const index = (match: (m: ServerMessage) => boolean) => socket.messages.findIndex(match);
    const mine = (m: ServerMessage) => m.type === "notification" && m.notification.sessionId === session.id;
    expect(index((m) => m.type === "session" && m.session.id === session.id && m.session.status === "waiting_approval")).toBeLessThan(index(mine));
    const ask = socket.messages.flatMap((m) => (m.type === "event" && m.event.kind === "approval_request" ? [m.event] : []))[0]!;
    await runner.post(`/api/sessions/${session.id}/approvals/${ask.approvalId}`, { decision: "deny" });
    await socket.waitFor((m) => m.type === "notification" && m.notification.kind === "finished" && m.notification.sessionId === session.id);
    expect(pushedTo(socket).map((n) => [n.seq, n.kind, n.body])).toEqual([
      [2, "needs_approval", approvalBody("Write", { file_path: `${runner.dir}/work/fake.txt` })],
      [3, "finished", fakeDecided("deny")],
    ]);
    expect(index((m) => m.type === "session" && m.session.id === session.id && m.session.status === "idle")).toBeLessThan(index((m) => mine(m) && m.type === "notification" && m.notification.kind === "finished"));
    socket.close();
  });

  test("a failed turn is pushed as an error, to every client", async () => {
    const [one, two] = [await connect(runner), await connect(runner)];
    const session = await runner.startSession("please fail");
    for (const socket of [one, two]) {
      const message = await socket.waitFor((m) => m.type === "notification" && m.notification.sessionId === session.id);
      expect(message).toMatchObject({ notification: { seq: 4, kind: "error", title: "please fail", body: failureBody(FAKE_ERROR) } });
      socket.close();
    }
  });

  test("nothing is replayed to a client that connects later: only `hello` arrives", async () => {
    const socket = await connect(runner);
    await Bun.sleep(50);
    expect(socket.messages.map((m) => m.type)).toEqual(["hello"]);
    expect((await notes(runner)).latest).toBe(4);
    socket.close();
  });
});

describe("turns that end in other ways", () => {
  /** One driver, scripted by the prompt. */
  const driver: AgentDriver = {
    async *run(input) {
      if (input.prompt === "throw") throw new Error("the driver broke");
      if (input.prompt === "silent") return;
      if (input.prompt === "not ok") {
        yield { type: "event", event: { kind: "result", ok: false, text: "ran out of turns" } };
      } else if (input.prompt === "bare") {
        yield { type: "event", event: { kind: "result", ok: true } };
      } else if (input.prompt === "unanswered") {
        void input.approve({ toolName: "Bash", input: { command: "rm -rf build" } });
        yield { type: "event", event: { kind: "result", ok: true, text: "gave up waiting" } };
      } else {
        yield { type: "event", event: { kind: "assistant_text", text: "first" } };
        yield { type: "event", event: { kind: "assistant_text", text: "the last text" } };
        yield { type: "event", event: { kind: "result", ok: true } };
      }
    },
  };
  const runner = testRunner({ driver });
  afterAll(() => runner.stop());

  async function run(prompt: string) {
    const socket = await connect(runner);
    const before = (await notes(runner)).latest;
    const session = await runner.startSession(prompt);
    await settled(socket, session.id);
    socket.close();
    return { session, added: (await notes(runner, `?after=${before}`)).notifications };
  }

  test("a result without text uses the turn's last assistant text", async () => {
    const { session, added } = await run("texts");
    expect(added).toMatchObject([{ kind: "finished", sessionId: session.id, title: "texts", body: "the last text" }]);
  });

  test("a result with nothing said still notifies", async () => {
    expect((await run("bare")).added).toMatchObject([{ kind: "finished", body: NO_TEXT }]);
  });

  test("a result that is not ok is an error", async () => {
    expect((await run("not ok")).added).toMatchObject([{ kind: "error", body: "Didn’t finish: ran out of turns" }]);
  });

  test("a driver that throws, or ends without a result, is an error", async () => {
    expect((await run("throw")).added).toMatchObject([{ kind: "error", body: "Didn’t finish: the driver broke" }]);
    expect((await run("silent")).added).toMatchObject([{ kind: "error", body: failureBody(NO_RESULT) }]);
    expect(failureBody("")).toBe("Didn’t finish");
  });

  test("an approval the turn ended on: one needs_approval, then finished", async () => {
    const { added } = await run("unanswered");
    expect(added.map((n) => [n.kind, n.body])).toEqual([
      ["needs_approval", "Allow rm?"],
      ["finished", "gave up waiting"],
    ]);
  });

  test("stopping the runner records nothing", async () => {
    const waiting: AgentDriver = {
      async *run(input) {
        await input.approve({ toolName: "Bash", input: { command: "sleep" } });
        yield { type: "event", event: { kind: "result", ok: true } };
      },
    };
    const other = testRunner({ driver: waiting });
    const socket = await connect(other);
    const session = await other.startSession("wait");
    await socket.waitFor((m) => m.type === "event" && m.sessionId === session.id && m.event.kind === "approval_request");
    socket.close();
    await other.stop();
    // A restart begins a new log: seq starts at 1 again and nothing is replayed.
    const again = testRunner({ dir: other.dir });
    try {
      expect(await notes(again)).toEqual({ notifications: [], latest: 0 });
    } finally {
      await again.stop();
    }
  });
});

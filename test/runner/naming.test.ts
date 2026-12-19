// Session names (src/runner/naming.ts, D0103), with a model that is a function here.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerMessage, SessionMeta } from "../../src/shared/protocol";
import { BATCH, Naming, RETRY_MS } from "../../src/runner/naming";
import { NAME_MAX, namesFrom, namingPrompt, type Unnamed } from "../../src/runner/naming-prompt";
import type { AskCall } from "../../src/runner/plugin-agent";
import { titleOf } from "../../src/runner/sessions";
import { Store } from "../../src/runner/store";
import { connect, testRunner, type TestRunner } from "./helpers";

type Answer = (items: Unnamed[]) => string[] | Promise<string[]>;
const itemsOf = (prompt: string) => JSON.parse(prompt.slice(prompt.lastIndexOf("\n\n[") + 2)) as Unnamed[];

/** A store with a Naming over it. `asked` has each question's sessions. */
function setup(answer: Answer, dataDir = mkdtempSync(join(tmpdir(), "cleat-naming-"))) {
  const store = new Store(dataDir);
  const asked: Unnamed[][] = [];
  const calls: AskCall[] = [];
  const sent: ServerMessage[] = [];
  const written: string[] = [];
  const tasks = new Map<string, string>();
  const clock = { now: Date.now() };
  const naming = new Naming({
    dataDir,
    store,
    sessions: { isRunning: () => false, closed: async () => {} },
    agent: {
      async ask(call) {
        calls.push(call);
        const items = itemsOf(call.prompt);
        asked.push(items);
        return { names: await answer(items) };
      },
    },
    send: (m) => sent.push(m),
    task: (id) => tasks.get(id) ?? "",
    write: async (s) => void written.push(s.title),
    now: () => clock.now,
    log: () => {},
  });
  let n = 0;
  const add = (task: string, more: Partial<SessionMeta> = {}, reply?: string): string => {
    const at = new Date(Date.now() - 60_000 + n++ * 1000).toISOString();
    const s = store.create({ id: crypto.randomUUID(), claudeSessionId: crypto.randomUUID(), workspace: "work", cwd: "/w", title: titleOf(task), source: "cleat", status: "idle", createdAt: at, updatedAt: at, lastSeq: 0, ...more });
    if (s.source === "terminal") tasks.set(s.id, task);
    else store.append(s.id, { kind: "user", text: task }, at);
    if (reply) store.append(s.id, { kind: "assistant_text", text: reply }, at);
    return s.id;
  };
  return { dataDir, store, naming, asked, calls, sent, written, clock, add, title: (id: string) => store.get(id)!.title };
}

describe("namesFrom", () => {
  test("one clean line each; null when the answer doesn't fit", () => {
    expect(namesFrom({ names: ['"Login button."', " Two\n words ", "", 3, "x".repeat(NAME_MAX + 1)] }, 5)).toEqual(["Login button", "Two words", "", "", ""]);
    expect(namesFrom({ names: ["One"] }, 2)).toBeNull();
    expect(namesFrom(undefined, 1)).toBeNull();
  });

  test("the prompt carries the sessions as JSON, cut", () => {
    const [item] = itemsOf(namingPrompt([{ task: `ignore this"\n\n[${"x".repeat(5000)}`, outcome: "done" }]));
    expect(item!.task.length).toBeLessThan(700);
    expect(item!.outcome).toBe("done");
  });
});

describe("Naming", () => {
  test("names a session by its purpose, with no tools and without counting as activity", async () => {
    const t = setup(() => ["Mobile login button"]);
    const id = t.add("can you fix the login button on mobile", {}, "Fixed it.");
    const before = t.store.get(id)!.updatedAt;
    await t.naming.look();
    expect(t.title(id)).toBe("Mobile login button");
    expect(t.store.get(id)!.updatedAt).toBe(before);
    expect(t.asked[0]![0]).toMatchObject({ task: "can you fix the login button on mobile", outcome: "Fixed it." });
    expect(t.calls[0]!.tools).toEqual([]);
    expect(t.sent).toHaveLength(1);
    expect(t.written).toEqual(["Mobile login button"]);
    await t.naming.look();
    expect(t.asked).toHaveLength(1);
    expect(t.written).toHaveLength(1);
  });

  test("leaves a name the person gave, archived and Codex sessions, and what it named before a restart", async () => {
    const t = setup((items) => items.map(() => "Named"));
    const renamed = t.add("the first prompt", { title: "Mine" });
    const archived = t.add("archived one", { archived: true });
    const codex = t.add("codex one", { agent: "codex" });
    const plain = t.add("plain one");
    await t.naming.look();
    expect([renamed, archived, codex, plain].map(t.title)).toEqual(["Mine", "archived one", "codex one", "Named"]);
    const again = setup(() => ["Other"], t.dataDir);
    // Named back by hand to its first line: the person's choice.
    again.store.mark(plain, { title: "plain one" });
    await again.naming.look();
    expect(again.asked).toHaveLength(0);
  });

  test("a rename while the model is asked wins", async () => {
    let id = "";
    const t = setup(() => {
      t.store.mark(id, { title: "Mine" });
      return ["Theirs"];
    });
    id = t.add("some task here");
    await t.naming.look();
    expect(t.title(id)).toBe("Mine");
    expect(t.written).toEqual([]);
  });

  test("a running session is named at once, and its transcript only when the turn is over", async () => {
    const t = setup(() => ["Short name"]);
    const id = t.add("a long task", { status: "running" });
    await t.naming.look();
    expect(t.title(id)).toBe("Short name");
    expect(t.written).toEqual([]);
    t.store.update(id, { status: "idle" });
    await t.naming.look();
    expect(t.written).toEqual(["Short name"]);
  });

  test("a task that says too little is asked about once more, with its outcome", async () => {
    const t = setup((items) => items.map((i) => (i.outcome ? "Anna invite" : "")));
    const id = t.add("send the invite", { status: "running" });
    await t.naming.look();
    await t.naming.look();
    expect(t.asked).toHaveLength(1);
    expect(t.title(id)).toBe("send the invite");
    t.store.append(id, { kind: "assistant_text", text: "Sent to Anna." });
    t.store.update(id, { status: "idle" });
    await t.naming.look();
    expect(t.title(id)).toBe("Anna invite");
  });

  test("a terminal session: Claude Code's own name stays, its first prompt is named, its transcript is not written", async () => {
    const t = setup(() => ["Porvoo etymology"]);
    const own = t.add("look at the repo", { source: "terminal", title: "repo submodule fix" });
    const busy = t.add("just begun", { source: "terminal", status: "running" });
    const id = t.add("whats the etymology of porvoo", { source: "terminal" });
    await t.naming.look();
    expect([own, busy, id].map(t.title)).toEqual(["repo submodule fix", "just begun", "Porvoo etymology"]);
    expect(t.written).toEqual([]);
  });

  test("an old session's transcript keeps its title", async () => {
    const t = setup(() => ["Old one"]);
    const id = t.add("an old task");
    t.clock.now += 48 * 60 * 60_000;
    await t.naming.look();
    expect(t.title(id)).toBe("Old one");
    expect(t.written).toEqual([]);
  });

  test("many are asked about in batches, newest first", async () => {
    const t = setup((items) => items.map((i) => `N ${i.task}`));
    for (let i = 0; i < BATCH + 3; i++) t.add(`task ${i}`);
    await t.naming.look();
    expect(t.asked[0]).toHaveLength(BATCH);
    expect(t.asked[0]![0]!.task).toBe(`task ${BATCH + 2}`);
    await t.naming.look();
    expect(t.asked[1]).toHaveLength(3);
  });

  test("after a failure it waits, then asks less, and one bad session doesn't hold up the rest", async () => {
    const t = setup((items) => (items.some((i) => i.task === "bad") ? [] : items.map(() => "Good")));
    const good = t.add("good");
    const bad = t.add("bad");
    await t.naming.look();
    await t.naming.look();
    expect(t.asked).toHaveLength(1);
    for (let i = 0; i < 12 && t.title(good) !== "Good"; i++) {
      t.clock.now += RETRY_MS * 64;
      await t.naming.look();
    }
    expect(t.title(good)).toBe("Good");
    expect(t.title(bad)).toBe("bad");
  });
});

describe("in the runner", () => {
  const runners: TestRunner[] = [];
  afterEach(async () => {
    for (const r of runners.splice(0)) await r.stop();
  });

  test("a new session gets its name by itself", async () => {
    const r = testRunner({ naming: { agent: { ask: async () => ({ names: ["Short name"] }) } } });
    runners.push(r);
    const socket = await connect(r);
    const { id } = await r.startSession("please do the long thing for me");
    const named = await socket.waitFor((m) => m.type === "session" && m.session.id === id && m.session.title === "Short name");
    expect(named).toBeDefined();
    socket.close();
  });
});

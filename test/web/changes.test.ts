// What a turn changed (src/web/changes.js), its turns (turns.js) and a list's glances (glances.js), D0093.
import { describe, expect, test } from "bun:test";
import type { SessionEvent } from "../../src/shared/protocol";
import { changesOf, changeText, lineDiff, shortPath } from "../../src/web/changes.js";
import { glances, TAIL } from "../../src/web/glances.js";
import { lastCalls, pullRequest, stepsText, turnsOf } from "../../src/web/turns.js";

let seq = 0;
const ev = (kind: string, fields: object = {}) => ({ seq: ++seq, ts: new Date(1_800_000_000_000 + seq * 1000).toISOString(), kind, ...fields }) as unknown as SessionEvent;
let call = 0;
/** A call and its result. */
const did = (name: string, input: unknown, content = "ok", isError = false) => {
  const toolUseId = `t${++call}`;
  return [ev("tool_use", { toolUseId, name, input }), ev("tool_result", { toolUseId, content, isError })];
};
const edit = (file_path: string, old_string: string, new_string: string, more = {}) => did("Edit", { file_path, old_string, new_string, ...more });
const only = (events: SessionEvent[]) => changesOf(events).files.map((f) => [f.path, changeText(f)]);

describe("the lines between two texts", () => {
  test("added and removed, whatever stays", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc")).toEqual({ added: 1, removed: 1 });
    expect(lineDiff("", "a\nb\n")).toEqual({ added: 2, removed: 0 });
    expect(lineDiff("a\nb", "")).toEqual({ added: 0, removed: 2 });
    expect(lineDiff("a\nb\nc\nd", "b\nx\nd")).toEqual({ added: 1, removed: 2 });
    expect(lineDiff("a\r\nb", "a\nb\n")).toEqual({ added: 0, removed: 0 });
  });
  test("too long to compare is not known, not guessed", () => {
    const many = (c: string) => Array.from({ length: 2100 }, (_, i) => `${c}${i}`).join("\n");
    expect(lineDiff(many("a"), many("b"))).toBeNull();
  });
});

describe("the files a turn changed", () => {
  test("an edit's lines are counted, several in one file together, in the order first touched", () => {
    expect(only([...edit("/w/b.ts", "a\nb", "a\nc\nd"), ...edit("/w/a.ts", "x", ""), ...edit("/w/b.ts", "q", "r")])).toEqual([["/w/b.ts", "+3 −2"], ["/w/a.ts", "−1"]]);
    expect(changesOf([...edit("/w/b.ts", "a", "b\nc"), ...edit("/w/a.ts", "x", "y")])).toMatchObject({ added: 3, removed: 2 });
  });
  test("an edit of an edit counts once, and one undone is no change", () => {
    expect(only([...edit("/w/a", "one", "two\nthree"), ...edit("/w/a", "three", "four")])).toEqual([["/w/a", "+2 −1"]]);
    expect(only([...edit("/w/a", "one", "two"), ...edit("/w/a", "zero\ntwo", "zero\nTWO\nx")])).toEqual([["/w/a", "+2 −1"]]);
    expect(only([...edit("/w/a", "one", "two"), ...edit("/w/a", "two", "one")])).toEqual([]);
  });
  test("a new file is all added, with what was edited in it after", () => {
    const made = did("Write", { file_path: "/w/n", content: "a\nb\nc\n" }, "File created successfully at: /w/n");
    expect(changesOf([...made, ...edit("/w/n", "b", "b\nb2")]).files).toEqual([{ path: "/w/n", kind: "new", added: 4, removed: 0 }]);
    expect(only([...made, ...edit("/w/n", "x\n", "x", { replace_all: true })])).toEqual([["/w/n", "+3"]]);
  });
  test("no numbers when they can't be known: a file written over, a replace-all, a notebook, Codex's", () => {
    const events = [
      ...did("Write", { file_path: "/w/over", content: "a" }, "The file /w/over has been updated."),
      ...edit("/w/all", "a", "b", { replace_all: true }),
      ...did("NotebookEdit", { notebook_path: "/w/n.ipynb", new_source: "1" }),
      ...did("Edit", { changes: [{ path: "/w/x", kind: "update" }, { path: "/w/y", kind: "add" }, { path: "/w/z", kind: "delete" }] }),
    ];
    expect(only(events)).toEqual([["/w/over", ""], ["/w/all", ""], ["/w/n.ipynb", ""], ["/w/x", ""], ["/w/y", "new"], ["/w/z", "deleted"]]);
    expect(changesOf([...events, ...edit("/w/k", "a", "b")])).toMatchObject({ added: null, removed: null });
  });
  test("a call that was denied, failed or is still waiting has changed nothing", () => {
    expect(only([...did("Edit", { file_path: "/w/a", old_string: "a", new_string: "b" }, "String to replace not found", true), ev("tool_use", { toolUseId: "open", name: "Write", input: { file_path: "/w/b", content: "x" } })])).toEqual([]);
  });
  test("anything malformed is passed over or has no numbers", () => {
    for (const input of [null, "x", {}, { file_path: 3 }, { changes: [null, {}] }]) expect(only(did("Edit", input))).toEqual([]);
    expect(only([...did("Edit", { file_path: "/w/a" }), ...did("MultiEdit", { file_path: "/w/b", edits: [{ old_string: "a", new_string: "b" }, null] }), ...did("Bash", { command: "rm x" })])).toEqual([["/w/a", ""], ["/w/b", ""]]);
    expect(only(edit("/w/$", "a", "$& $1"))).toEqual([["/w/$", "+1 −1"]]);
  });
  test("a path inside the session's folder is short", () => {
    expect(shortPath("/w/cleat/src/a.ts", "/w/cleat/")).toBe("src/a.ts");
    expect(shortPath("/w/cleat-2/a.ts", "/w/cleat")).toBe("/w/cleat-2/a.ts");
    expect(shortPath("a.ts")).toBe("a.ts");
    expect(shortPath("C:\\w\\cleat\\a.ts", "C:\\w\\cleat")).toBe("a.ts");
  });
});

describe("the turns", () => {
  test("what was asked, what came of it, the steps between, and every event once", () => {
    const events = [ev("user", { text: "Go" }), ev("assistant_text", { text: "Looking." }), ...edit("/w/a", "a", "b"), ev("assistant_text", { text: "Done." }), ev("result", { ok: true, durationMs: 4200, text: "Done." }), ev("user", { text: "More" }), ...did("Bash", { command: "ls" })];
    const [first, second] = turnsOf(events, { live: true });
    expect(first).toMatchObject({ user: { text: "Go" }, outcome: { text: "Done." }, count: 1, state: "done", error: "", durationMs: 4200 });
    expect(first!.steps.map((e) => e.kind)).toEqual(["assistant_text", "tool_use", "tool_result"]);
    expect(first!.changes.files).toHaveLength(1);
    expect(second).toMatchObject({ outcome: null, count: 1, state: "running", endedAt: null });
    expect(turnsOf(events).at(-1)!.state).toBe("done");
    expect(turnsOf(events).flatMap((t) => t.events)).toEqual(events);
    expect(turnsOf([])).toEqual([]);
  });
  test("a failed and a stopped one say so, and a history read from its middle has no question", () => {
    expect(turnsOf([ev("user"), ev("error", { message: "No display" })])[0]).toMatchObject({ state: "failed", error: "No display" });
    expect(turnsOf([ev("user"), ev("result", { ok: false, text: "Limit" })])[0]).toMatchObject({ state: "failed", error: "Limit", outcome: null });
    expect(turnsOf([ev("user"), ev("stopped")])[0]).toMatchObject({ state: "stopped" });
    expect(turnsOf([ev("assistant_text", { text: "x" })])[0]).toMatchObject({ user: null, outcome: { text: "x" } });
  });
  test("the fold's words and the last steps", () => {
    expect([0, 1, 14].map(stepsText)).toEqual(["What it said", "The one step", "The 14 steps"]);
    const turn = turnsOf([ev("user"), ...[1, 2, 3, 4].flatMap((n) => did("Bash", { command: `c${n}` }))])[0]!;
    expect(lastCalls(turn).map((e) => (e as unknown as { input: { command: string } }).input.command)).toEqual(["c4", "c3", "c2"]);
  });
});

describe("the pull request a turn came to", () => {
  const PR = "https://github.com/kaitila/cleat/pull/117";
  const of = (text: string, state: "done" | "running" | "failed" = "done") => pullRequest({ state, outcome: { text, seq: 1 } });
  test("the one its outcome links to, however often", () => {
    const pr = { url: PR, number: 117 };
    expect(of(`${PR} is merged.`)).toEqual(pr);
    expect(of(`[PR #117](${PR}) is open: ${PR}/files`)).toEqual(pr);
  });
  test("none, when there is no link, several, another host or no end yet", () => {
    expect(of("PR #117 is merged.")).toBeNull();
    expect(of(`${PR} and https://github.com/kaitila/cleat/pull/118`)).toBeNull();
    expect(of("https://github.com.evil.example/kaitila/cleat/pull/117")).toBeNull();
    expect(of(`https://evil.example/?to=${PR}`)).toBeNull();
    expect(of("https://github.com/kaitila/cleat/pull/117abc")).toBeNull();
    expect(of(PR, "running")).toBeNull();
    expect(of(PR, "failed")).toBeNull();
    expect(pullRequest({ state: "done", outcome: null })).toBeNull();
  });
});

describe("a list's glances", () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));
  test("asks only for the newest events of the rows on show, two at a time, once", async () => {
    const asked: [string, number][] = [];
    const answers: (() => void)[] = [];
    const g = glances({ load: (id, after) => { asked.push([id, after]); return new Promise((r) => answers.push(() => r([ev("assistant_text", { text: id })]))); } });
    const rows = ["a", "b", "c"].map((id) => ({ id, lastSeq: 100 }));
    g.want(rows);
    g.want(rows);
    expect(asked).toEqual([["a", 100 - TAIL], ["b", 100 - TAIL]]);
    answers[0]!();
    await tick();
    expect(g.get("a")?.outcome).toBe("a");
    expect(asked).toHaveLength(3);
  });
  test("an event that comes while a session's are on their way is kept, in its place", async () => {
    let answer = (_: SessionEvent[]) => {};
    const changed: string[] = [];
    const g = glances({ onChange: (id) => changed.push(id), load: () => new Promise((r) => (answer = r)) });
    const early = ev("assistant_text", { text: "early" });
    const late = ev("assistant_text", { text: "late" });
    g.want([{ id: "a", lastSeq: early.seq }]);
    g.event("a", late);
    expect(g.get("a")).toBeNull();
    answer([early]);
    await tick();
    expect(g.get("a")?.outcome).toBe("late");
    expect(changed).toEqual(["a"]);
  });
  test("one removed stays gone, one not reachable stays empty, and a reset asks again", async () => {
    let fail = true;
    let calls = 0;
    const g = glances({ load: async () => { calls++; if (fail) throw new Error("no"); return [ev("assistant_text", { text: "x" })]; } });
    g.want([{ id: "a", lastSeq: 1 }]);
    await tick();
    expect(g.get("a")).toBeNull();
    fail = false;
    g.reset();
    g.want([{ id: "a", lastSeq: 1 }]);
    g.drop("a");
    await tick();
    expect(g.get("a")).toBeNull();
    expect(calls).toBe(2);
  });
});

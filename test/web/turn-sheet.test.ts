// The pure rules of the sheet (src/web/turn-sheet.js) and of the place to answer (ask-place.js), D0093.
// What they look like, and that they hold still, is in chat-ui.ts.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ASKED_MAX, askedIsLong, askedRest, cameOf, failedText, foldText, NO_WORDS, restOf, tookText } from "../../src/web/turn-sheet.js";
import { ARM_MS, fromText, nextAsk } from "../../src/web/ask-place.js";
import { turnsOf } from "../../src/web/turns.js";
import { call, done, says, user } from "./sheet-sessions";
import type { NewEvent } from "../../src/runner/agent";

const turn = (...events: NewEvent[]) => turnsOf(events.map((e, i) => ({ seq: i + 1, ts: new Date(i * 1000).toISOString(), ...e })) as never)[0]! as never;

describe("a turn in words", () => {
  test("what was asked is one line until it is long or has more lines", () => {
    expect(askedIsLong("Fix it")).toBe(false);
    expect(askedIsLong("Fix it\n")).toBe(false);
    expect(askedIsLong("Fix it\nand that")).toBe(true);
    expect(askedIsLong("x".repeat(ASKED_MAX + 1))).toBe(true);
  });

  test("an earlier turn's second line: what came of it, however it ended", () => {
    expect(cameOf(turn(user("a"), says("**Done**, all of it.\n\nMore."), done()))).toContain("all of it");
    expect(cameOf(turn(user("a"), says("Half"), { kind: "error", message: "No display.\nMore" }))).toBe("Didn’t finish: No display");
    expect(cameOf(turn(user("a"), says("Half"), { kind: "stopped" }))).toBe("You stopped it");
    expect(cameOf(turn(user("a"), ...call("Read", {}), done()))).toBe(NO_WORDS);
  });

  test("under the title comes only what the title doesn't say", () => {
    const task = "Make the notch step aside when a full-screen window is under it, and bring it back once the window has gone";
    expect(askedRest("Fix it", "Fix it")).toBe("");
    expect(askedRest("Fix it\n\nThe build is red.", "Fix it")).toBe("The build is red.");
    expect(askedRest(task, "Make the notch step aside when a full-screen window is under it, and bring it…")).toBe("…back once the window has gone");
    // A title from before, cut inside a word.
    expect(askedRest(task, task.slice(0, 80))).toBe("…back once the window has gone");
    // A name of its own, or the start of it typed by hand: all of it is said.
    expect(askedRest(task, "Notch")).toBe(task);
    expect(askedRest(task, "Make the notch")).toBe(task);
    expect(askedRest(task, undefined)).toBe(task);
  });

  test("how long and how much, nothing under a second or when the events don't say", () => {
    expect(tookText(turn(user("a"), says("b"), done(372_000, 0.42)))).toBe("6m 12s · $0.42");
    expect(tookText(turn(user("a"), says("b"), { kind: "result", ok: true, durationMs: 20 }))).toBe("");
    expect(tookText(turn(user("a"), says("b")))).toBe("");
  });

  test("the fold counts the calls, and names what else is in there", () => {
    expect(foldText(turn(user("a"), ...call("Read", {}), ...call("Read", {}), says("b"), done()))).toBe("The 2 steps");
    expect(foldText(turn(user("a"), says("b"), done()))).toBe("");
    expect(foldText(turn(user("a"), { kind: "permission_mode", requested: "auto", mode: "default" }, says("b"), done()))).toBe("A note");
  });

  test("how many of its calls didn't work, said beside the fold", () => {
    expect(failedText(turn(user("a"), ...call("Read", {}), ...call("Bash", {}, "no", true), says("b"), done()))).toBe("1 didn’t work");
    expect(failedText(turn(user("a"), ...call("Read", {}), done()))).toBe("");
  });

  test("a call's input is never cut down silently: what isn't drawn its own way is left over", () => {
    expect(restOf({ command: "ls", description: "List", timeout: 5 }, ["command", "description"])).toEqual({ timeout: 5 });
    expect(restOf({ command: "ls" }, ["command"])).toBeUndefined();
  });
});

describe("one place to answer, which holds still", () => {
  const still = { current: "a", wanted: "a", stillOpen: true, pointed: false, busy: false, answered: false };

  test("another request never takes the place under a pointer or a keyboard", () => {
    expect(nextAsk({ ...still, wanted: "b", pointed: true, busy: true })).toEqual({ hold: true, over: false });
    expect(nextAsk({ ...still, wanted: "b", busy: true })).toEqual({ hold: true, over: false });
    expect(nextAsk({ ...still, wanted: "b" })).toEqual({ show: "b" });
  });

  test("answered elsewhere, it stays under the pointer as over, and goes once the pointer has", () => {
    expect(nextAsk({ ...still, wanted: "b", stillOpen: false, pointed: true, busy: true })).toEqual({ hold: true, over: true });
    expect(nextAsk({ ...still, wanted: "b", stillOpen: false })).toEqual({ show: "b" });
    expect(nextAsk({ ...still, wanted: null, stillOpen: false, answered: true, pointed: true, busy: true })).toEqual({ show: null });
  });

  test("an empty place takes what waits, and a new request takes no press at once", () => {
    expect(nextAsk({ ...still, current: null, wanted: "b", pointed: true, busy: true })).toEqual({ show: "b" });
    expect(ARM_MS).toBeGreaterThanOrEqual(400);
  });

  test("another session's name is one line, with its hidden characters written out", () => {
    expect(fromText("Notch\nsteps  aside")).toBe("Notch steps aside");
    expect(fromText("a\u202eb")).not.toContain("\u202e");
    expect(fromText("x".repeat(200)).length).toBeLessThanOrEqual(60);
    expect(fromText("")).toBe("Untitled");
  });
});

test("the sheet puts text in the page only as text", () => {
  for (const file of ["turn-sheet.js", "ask-place.js"]) expect(readFileSync(join(import.meta.dir, "..", "..", "src", "web", file), "utf8")).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

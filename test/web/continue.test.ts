// Which session a task typed in the pop-up is offered to go on with (D0099).
import { describe, expect, test } from "bun:test";
import { continuable, continueBody, sessionFor, wordsOf } from "../../src/web/continue.js";

const session = (id: string, title: string, over: object = {}) => ({ id, title, workspace: "cleat", status: "idle", updatedAt: `2026-12-18T1${id}:00:00Z`, ...over });
const ALL = [
  session("1", "Installer: calm output"),
  session("2", "Calendar: week view"),
  session("3", "Self-test on the linux layout"),
  session("4", "Why is the dock slow to open?"),
];
const CAME: Record<string, string> = { 1: "One calm line per step, and every failure links to its own page.", 2: "A row per day, meetings as plain text" };
const find = (text: string, options: object = {}, all = ALL) => sessionFor(text, all, { workspace: "cleat", outcome: (id) => CAME[id] ?? "", ...options })?.id ?? null;

describe("sessionFor", () => {
  test("the slide's own task goes on with the installer's session", () => {
    expect(find("Also print the error code in the installer’s last line")).toBe("1");
  });
  test("two words of it are enough without an \"Also\", from its title or from what came of it", () => {
    expect(find("make the calendar show a week from Monday")).toBe("2");
    expect(find("the installer should say which step failed, and the failure page")).toBe("1");
  });
  test("one shared word alone is not a plain match", () => {
    expect(find("Write an installer for Windows")).toBeNull();
  });
  test("what came of it alone, with nothing of the title, is none", () => {
    expect(find("Also move the meetings to plain text")).toBeNull();
  });
  test("words that every task has say nothing", () => {
    expect(find("Also fix the test")).toBeNull();
    expect(find("also")).toBeNull();
    expect(find("")).toBeNull();
  });
  test("two that match alike are no match", () => {
    expect(find("Also the installer", {}, [session("1", "Installer: calm output"), session("2", "Installer: fewer questions")])).toBeNull();
  });
  test("only this workspace's, and none that is at work, waits or is archived", () => {
    for (const over of [{ workspace: "web" }, { status: "running" }, { status: "waiting_approval" }, { archived: true }]) {
      expect(find("Also print the code in the installer", {}, [session("1", "Installer: calm output", over)])).toBeNull();
    }
    expect(find("Also print the code in the installer", {}, [session("1", "Installer: calm output", { status: "error" })])).toBe("1");
  });
  test("the one on show stays while a word of its title does, and goes with it", () => {
    expect(find("the installer", { shown: "1" })).toBe("1");
    expect(find("the inst", { shown: "1" })).toBeNull();
  });
});

test("wordsOf drops plurals, possessives, numbers and common words", () => {
  expect([...wordsOf("Fix the installer's 3 steps, and installers")]).toEqual(["installer", "step"]);
});

test("continuable is the newest first", () => {
  expect(continuable(ALL, "cleat").map((s) => s.id)).toEqual(["4", "3", "2", "1"]);
});

test("continueBody names pictures and force only when there are any", () => {
  expect(continueBody("a")).toEqual({ prompt: "a" });
  expect(continueBody("a", ["/p.png"], true)).toEqual({ prompt: "a", images: ["/p.png"], force: true });
});

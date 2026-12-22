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
  test("none of another workspace on one word of its title, and none that is at work, waits or is archived", () => {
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

// D0131: what is around the task besides its words.
describe("sessionFor with what was seen and when", () => {
  const seen = (picture = "", front = "") => ({ picture: wordsOf(picture), front: wordsOf(front) });
  const NOW = Date.parse("2026-12-18T15:00:00Z");
  const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
  test("three words of a title in the picture are plain, with nothing of it typed; two are not", () => {
    expect(find("why does this happen", { seen: seen("calendar week") })).toBeNull();
    expect(find("why does this happen", { seen: seen("Calendar week view Monday Tuesday") })).toBe("2");
    expect(find("", { seen: seen("Calendar week view") })).toBe("2");
  });
  test("one word of a title in the picture is not, unless the task goes on", () => {
    expect(find("why does this happen", { seen: seen("installer exited 1") })).toBeNull();
    expect(find("Also this one", { seen: seen("installer exited 1") })).toBeNull();
    expect(find("Also this, the output", { seen: seen("installer exited 1") })).toBe("1");
  });
  test("the window alone is never plain, but it helps a task that goes on", () => {
    expect(find("why does this happen", { seen: seen("", "Calendar week view") })).toBeNull();
    expect(find("", { seen: seen("", "Calendar week view") })).toBeNull();
    expect(find("Also the output", { seen: seen("", "installer.ts") })).toBe("1");
  });
  test("of two that the words match alike, the one at work just now is meant", () => {
    const two = [session("1", "Installer: calm output", { updatedAt: ago(3) }), session("2", "Installer: fewer questions", { updatedAt: ago(600) })];
    expect(find("Also the installer", { now: NOW }, two)).toBe("1");
    expect(find("Also the installer", {}, two)).toBeNull();
  });
  test("a task that goes on with no telling word is about the one fresh session", () => {
    const all = [session("1", "Installer: calm output", { updatedAt: ago(5) }), session("2", "Calendar: week view", { updatedAt: ago(90) })];
    expect(find("Also make it blue", { now: NOW }, all)).toBe("1");
    expect(find("make it blue", { now: NOW }, all)).toBeNull();
    // Two fresh: the one the dock was last left on, else none.
    const both = [session("1", "Installer: calm output", { updatedAt: ago(5) }), session("2", "Calendar: week view", { updatedAt: ago(8) })];
    expect(find("Also make it blue", { now: NOW }, both)).toBeNull();
    expect(find("Also make it blue", { now: NOW, last: "2" }, both)).toBe("2");
    // A word of another's title says that one, not the fresh one.
    expect(find("Also make the calendar blue", { now: NOW }, all)).toBe("2");
  });
});

describe("sessionFor: what was seen never stands in for what is typed", () => {
  const seen = (picture = "", front = "") => ({ picture: wordsOf(picture), front: wordsOf(front) });
  test("one typed title word with a window word is not plain", () => {
    expect(find("the installer", { seen: seen("", "calm output") })).toBeNull();
  });
  test("an offer the picture made is not held by the picture once the words say otherwise", () => {
    expect(find("why does this happen", { seen: seen("Calendar week view"), shown: "2" })).toBe("2");
    expect(find("Write a release note", { seen: seen("calendar"), shown: "2" })).toBeNull();
  });
  test("the fresh session is not offered when what came of another matches", () => {
    const NOW = Date.parse("2026-12-18T15:00:00Z");
    const all = [session("1", "Installer: calm output", { updatedAt: new Date(NOW - 5 * 60_000).toISOString() }), session("2", "Calendar: week view")];
    expect(find("Also put the meetings in plain text", { now: NOW }, all)).toBeNull();
  });
});

test("a picture of what came of a session (its own draft) is plain, though no word of its title is in it (D0132)", () => {
  const draft = "I built Cleat over the past few weeks. It's my attempt to make working with multiple agents feel calm. It takes the friction out of handing off tasks, and out of keeping track of which ones need your input. It's open source and free to use with your Claude or Codex subscription.";
  const all = [session("1", "Launch post angles"), session("2", "Installer: calm output"), session("3", "Calendar: week view")];
  const came = { 1: draft, 2: "One calm line per step, and every failure links to its own page." } as Record<string, string>;
  const picture = "launch post draft I built Cleat over the past few weeks. It's my attempt to make working with multiple agents feel calm. It removes friction from handing over tasks, and monitoring when they need more input. It's open source, and free to use. Uses your existing Claude or Codex subscription.";
  const got = (text: string, p: string) => sessionFor(text, all, { workspace: "cleat", outcome: (id: string) => came[id] ?? "", seen: { picture: wordsOf(p), front: new Set() } })?.id ?? null;
  expect(got("I like this sort of structure, help build it out a bit more", picture)).toBe("1");
  // A few shared words are not enough.
  expect(got("help build it out a bit more", "calm agents tasks")).toBeNull();
});

// D0133: another workspace's sessions, and one word for a session at work just now.
describe("sessionFor across workspaces", () => {
  const NOW = Date.parse("2026-12-18T15:00:00Z");
  const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
  const post = session("9", "Launch post angles", { workspace: "web" });
  test("another workspace's session is offered with two words of its title typed, not one", () => {
    expect(find("now is this still too sloppy for a launch post?", {}, [...ALL, post])).toBe("9");
    expect(find("write a post about the release", {}, [...ALL, post])).toBeNull();
  });
  test("this workspace's plain match comes first", () => {
    const here = session("5", "Launch post for the installer");
    expect(find("the launch post for the installer, shorter", {}, [...ALL, here, post])).toBe("5");
  });
  test("a picture of what came of another workspace's session is plain", () => {
    const draft = "I built Cleat over the past few weeks. It's my attempt to make working with multiple agents feel calm. It takes the friction out of handing off tasks, and out of keeping track of which ones need your input.";
    const seen = { picture: wordsOf(`launch post draft ${draft}`), front: new Set<string>() };
    const got = sessionFor("how could I make this better?", [...ALL, post], { workspace: "cleat", outcome: (id: string) => (id === "9" ? draft : CAME[id] ?? ""), seen })?.id;
    expect(got).toBe("9");
  });
  test("one word of its title is enough for a session at work in the last half hour, with another word typed", () => {
    const all = [session("1", "Installer: calm output", { updatedAt: ago(10) }), session("2", "Calendar: week view", { updatedAt: ago(120) })];
    expect(find("the installer should be quieter", { now: NOW }, all)).toBe("1");
    expect(find("installer?", { now: NOW }, all)).toBeNull();
    expect(find("the calendar should be quieter", { now: NOW }, all)).toBeNull();
  });
});

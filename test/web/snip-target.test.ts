// Where the snip's task goes (src/web/snip-target.js, D0072): a new task by default, or a reply to a
// session that exists, the one the dock was last left on offered first.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OPEN_IN_TERMINAL } from "../../src/shared/protocol";
import { APPROVAL_OPEN, BUSY } from "../../src/runner/sessions";
import { offeredSession, pickerRows, replyable, replyBody, replyRefusal, sessionTitle, stepRow, targetText } from "../../src/web/snip-target.js";

const WEB = join(import.meta.dir, "..", "..", "src", "web");
const source = (file: string) => readFileSync(join(WEB, file), "utf8");

const s = (id: string, updatedAt: string, more: Record<string, unknown> = {}) => ({ id, title: `Title ${id}`, workspace: "web", updatedAt, ...more });
const sessions = [
  s("old", "2026-12-01T10:00:00.000Z"),
  s("new", "2026-12-05T10:00:00.000Z"),
  s("gone", "2026-12-06T10:00:00.000Z", { archived: true }),
  s("mid", "2026-12-03T10:00:00.000Z", { title: "Fix the login button", workspace: "app" }),
];

describe("the session offered first", () => {
  test("only unarchived sessions, newest activity first", () => {
    expect(replyable(sessions).map((x) => x.id)).toEqual(["new", "mid", "old"]);
  });

  test("the one the dock was last left on, while it can be replied to", () => {
    expect(offeredSession(sessions, "old")).toBe("old");
    expect(offeredSession(sessions, "mid")).toBe("mid");
  });

  test("else the newest: nothing remembered, one gone, or one archived since", () => {
    expect(offeredSession(sessions, null)).toBe("new");
    expect(offeredSession(sessions, "deleted")).toBe("new");
    expect(offeredSession(sessions, "gone")).toBe("new");
  });

  test("none with no session to reply to", () => {
    expect(offeredSession([], "old")).toBeNull();
    expect(offeredSession([s("a", "2026-12-01T00:00:00.000Z", { archived: true })], null)).toBeNull();
  });
});

describe("the picker", () => {
  test("the offered session first, then the rest newest first, archived ones never", () => {
    expect(pickerRows(sessions, { first: "old" }).map((x) => x.id)).toEqual(["old", "new", "mid"]);
    expect(pickerRows(sessions, { first: "new" }).map((x) => x.id)).toEqual(["new", "mid", "old"]);
    expect(pickerRows(sessions).map((x) => x.id)).toEqual(["new", "mid", "old"]);
  });

  test("the find narrows by every word, in the title or the workspace, any case", () => {
    expect(pickerRows(sessions, { query: "LOGIN", first: "old" }).map((x) => x.id)).toEqual(["mid"]);
    expect(pickerRows(sessions, { query: "app fix" }).map((x) => x.id)).toEqual(["mid"]);
    expect(pickerRows(sessions, { query: "web", first: "old" }).map((x) => x.id)).toEqual(["old", "new"]);
    expect(pickerRows(sessions, { query: "nothing like it" })).toEqual([]);
    expect(pickerRows(sessions, { query: "  " }).length).toBe(3);
  });

  test("Up and Down move the highlight, going round", () => {
    const rows = pickerRows(sessions, { first: "old" });
    expect(stepRow(rows, "old", 1)).toBe("new");
    expect(stepRow(rows, "mid", 1)).toBe("old");
    expect(stepRow(rows, "old", -1)).toBe("mid");
    expect(stepRow(rows, null, 1)).toBe("old");
    expect(stepRow([], null, 1)).toBeNull();
  });
});

describe("the target in words", () => {
  test("a new task names its workspace; a reply, its session", () => {
    expect(targetText({ kind: "new" }, "web")).toBe("New task in web");
    expect(targetText({ kind: "new" }, null)).toBe("New task");
    expect(targetText({ kind: "reply", session: s("a", "x", { title: "Fix the button" }) })).toBe("Reply to Fix the button");
    expect(sessionTitle({ id: "a", title: "  " })).toBe("untitled session");
    expect(sessionTitle(null)).toBe("untitled session");
  });
});

describe("the reply", () => {
  test("its body is the task and the snip's picture, with force only when sent anyway", () => {
    const path = "/tmp/cleat/snip-1.png";
    expect(replyBody("misaligned", path)).toEqual({ prompt: "misaligned", imagePath: path });
    expect(replyBody("misaligned", path, true)).toEqual({ prompt: "misaligned", imagePath: path, force: true });
  });

  test("a 409 while a turn runs or an approval is open says why in the runner's words", () => {
    expect(replyRefusal(409, BUSY)).toEqual({ text: BUSY, anyway: false });
    expect(replyRefusal(409, APPROVAL_OPEN)).toEqual({ text: APPROVAL_OPEN, anyway: false });
    expect(replyRefusal(400, "prompt is empty")).toEqual({ text: "prompt is empty", anyway: false });
  });

  test("a 409 for a session open in a terminal offers sending anyway", () => {
    expect(replyRefusal(409, OPEN_IN_TERMINAL)).toEqual({ text: "It looks open in a terminal.", anyway: true });
    expect(replyRefusal(400, OPEN_IN_TERMINAL).anyway).toBe(false);
  });
});

describe("the snip page uses it", () => {
  const snip = source("snip.js");

  test("⌘K turns the target, a reply posts to the session's messages, and the dock is told where to open", () => {
    expect(snip).toContain("commandK(e)");
    expect(snip).toContain("/api/sessions/${encodeURIComponent(reply.id)}/messages");
    expect(snip).toContain("replyBody(prompt, imagePath, force)");
    expect(snip).toContain("saveSession(storage(), reply.id)");
    expect(snip).toContain("savedSession(storage())");
  });

  test("the default target is a new task", () => {
    expect(snip).toContain('let target = { kind: "new" };');
  });

  test("the module touches no DOM", () => {
    const code = source("snip-target.js").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(code).not.toMatch(/\b(?:document|window|navigator|localStorage|fetch)\b/);
  });
});

// The pure rules of managing sessions in the pages (src/web/chat-manage.js, D0020): which sessions
// a list shows and in what order, what a session's menu offers, and what the delete confirmation says.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { archivedLine, canDelete, canFork, canStop, deleteConfirm, menuItems, namesWorkspace, ordered, visible, workspacesOf } from "../../src/web/chat-manage.js";

const at = (minutes: number) => new Date(Date.UTC(2026, 10, 15, 12, minutes)).toISOString();
const s = (id: string, extra: Record<string, unknown> = {}) => ({ id, status: "idle", updatedAt: at(0), title: id, workspace: "work", source: "cleat", claudeSessionId: `c-${id}`, ...extra });

describe("the list", () => {
  test("rows name their workspace only when the list spans more than one and none is chosen", () => {
    const list = [s("a", { workspace: "web" }), s("b", { workspace: "api" }), s("c", { workspace: "web", archived: true })];
    expect(namesWorkspace(list)).toBe(true);
    expect(namesWorkspace(list, { workspace: "web" })).toBe(false);
    expect(namesWorkspace(list, { archived: true })).toBe(false);
    expect(namesWorkspace([s("a"), s("b")])).toBe(false);
  });

  test("pinned first, then the newest activity first", () => {
    const list = [s("old", { updatedAt: at(1) }), s("new", { updatedAt: at(9) }), s("pinned-old", { updatedAt: at(0), pinned: true }), s("pinned-new", { updatedAt: at(5), pinned: true })];
    expect(ordered(list).map((x) => x.id)).toEqual(["pinned-new", "pinned-old", "new", "old"]);
  });

  test("archived sessions only in the Archived view, and the others only outside it", () => {
    const list = [s("a"), s("b", { archived: true })];
    expect(visible(list).map((x) => x.id)).toEqual(["a"]);
    expect(visible(list, { archived: true }).map((x) => x.id)).toEqual(["b"]);
  });

  test("search: every word in the title or the workspace, ignoring case; the workspace filter", () => {
    const list = [s("Fix the Login page", { workspace: "web" }), s("Login API", { workspace: "api" }), s("Docs", { workspace: "web" })];
    expect(visible(list, { query: "login" }).map((x) => x.id).sort()).toEqual(["Fix the Login page", "Login API"]);
    expect(visible(list, { query: "LOGIN web" }).map((x) => x.id)).toEqual(["Fix the Login page"]);
    expect(visible(list, { query: "  " }).length).toBe(3);
    expect(visible(list, { workspace: "web" }).map((x) => x.id).sort()).toEqual(["Docs", "Fix the Login page"]);
    expect(visible(list, { workspace: "web", query: "docs" }).map((x) => x.id)).toEqual(["Docs"]);
    expect(workspacesOf(list)).toEqual(["api", "web"]);
  });
});

describe("what a session offers", () => {
  test("Stop only while the runner runs its turn, not one arriving from a terminal", () => {
    expect(canStop(s("a", { status: "running" }))).toBe(true);
    expect(canStop(s("a", { status: "waiting_approval" }))).toBe(true);
    expect(canStop(s("a", { status: "running", terminalTurn: true }))).toBe(false);
    expect(canStop(s("a"))).toBe(false);
  });

  test("Delete only for a session cleat started, between turns; a terminal session has no Delete at all", () => {
    expect(canDelete(s("a"))).toBe(true);
    expect(canDelete(s("a", { status: "error" }))).toBe(true);
    expect(canDelete(s("a", { status: "running" }))).toBe(false);
    expect(canDelete(s("a", { source: "terminal" }))).toBe(false);
    expect(menuItems(s("a", { source: "terminal" })).map((i) => i.action)).toEqual(["rename", "pin", "fork", "archive"]);
    expect(menuItems(s("a")).map((i) => i.action)).toEqual(["rename", "pin", "fork", "archive", "delete"]);
    expect(menuItems(s("a", { status: "running" })).find((i) => i.action === "delete")?.disabled).toBe(true);
  });

  test("Fork needs a conversation between turns", () => {
    expect(canFork(s("a"))).toBe(true);
    expect(canFork(s("a", { claudeSessionId: null }))).toBe(false);
    expect(canFork(s("a", { status: "running" }))).toBe(false);
  });

  test("the labels follow the flags; the dock's menu is Rename, Pin, Archive", () => {
    expect(menuItems(s("a", { pinned: true, archived: true, cwd: "/nowhere" })).map((i) => i.label)).toEqual(["Rename", "Unpin", "Fork", "Continue in terminal", "Unarchive", "Delete"]);
    // Nothing to continue before the agent has given its id.
    expect(menuItems(s("a", { claudeSessionId: null })).map((i) => i.action)).not.toContain("resume");
    expect(menuItems(s("a"), false).map((i) => i.label)).toEqual(["Rename", "Pin", "Archive"]);
  });

  test("one at work here moves to the terminal; Codex's, and one that is there already, are continued by their command", () => {
    const label = (more: object) => menuItems(s("a", { claudeSessionId: "c", cwd: "/w", ...more })).find((i) => i.action === "resume")?.label;
    expect(label({ status: "running" })).toBe("Move to terminal");
    expect(label({ status: "waiting_approval" })).toBe("Move to terminal");
    expect(label({})).toBe("Continue in terminal");
    expect(label({ status: "running", terminalTurn: true })).toBe("Continue in terminal");
    expect(label({ status: "running", agent: "codex" })).toBe("Continue in terminal");
    expect(label({ status: "running", claudeSessionId: null })).toBeUndefined();
  });

  test("the delete confirmation names the session, the transcript that goes, and that it can't come back", () => {
    const c = deleteConfirm(s("Fix the bug"));
    expect(c.title).toBe("Delete “Fix the bug”?");
    expect(c.body).toContain("Claude Code transcript");
    expect(c.body).toContain("can’t be undone");
    expect(c.body).toContain("archive");
    expect(c.confirm).toBe("Delete");
    expect(archivedLine(s("x", { title: "" }))).toBe("Archived “Untitled”.");
  });
});

test("chat-manage.js puts titles in the page only as text", () => {
  const js = readFileSync(join(import.meta.dir, "..", "..", "src", "web", "chat-manage.js"), "utf8");
  expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

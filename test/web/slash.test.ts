// The slash commands' list (slash.js, D0087): its pure helpers. The list itself, in the pop-up, the
// chat and the dock, is driven in a browser by test/web/slash-ui.ts.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SlashCommand } from "../../src/shared/protocol";
import { FAKE_COMMANDS } from "../../src/runner/agent-fake";

const WEB = join(import.meta.dir, "..", "..", "src", "web");
// A plain JavaScript module with no types: imported by a computed path, so tsc leaves it alone.
const { slashQuery, matching, isWhole, firstRow, slashKey, sourceLabel, MAX_ROWS, NO_MATCH } = (await import(join(WEB, "slash.js"))) as {
  slashQuery(text: string | null): string | null;
  matching(commands: SlashCommand[], query: string): SlashCommand[];
  isWhole(command: SlashCommand | undefined, query: string): boolean;
  firstRow(active: number, first: number, count: number, max?: number): number;
  slashKey(event: { key: string; shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean }, state: { count: number; whole: boolean }): string | null;
  sourceLabel(source: string): string;
  MAX_ROWS: number;
  NO_MATCH: string;
};
const found = (query: string) => matching(FAKE_COMMANDS, query).map((c) => c.name);

describe("when the list is open", () => {
  test("a / at the very start, while only a name is typed", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/comp")).toBe("comp");
    expect(slashQuery("/reports:we")).toBe("reports:we");
    for (const text of ["", "hello", " /comp", "see /comp", "/compact ", "/compact keep", "/comp\n", null]) expect(slashQuery(text)).toBeNull();
  });
});

describe("which commands", () => {
  test("by prefix, whatever the case, in the runner's order; all of them for a lone /", () => {
    expect(found("")).toEqual(FAKE_COMMANDS.map((c) => c.name));
    expect(found("co")).toEqual(["compact", "context", "usage"]);
    expect(found("COM")).toEqual(["compact"]);
    // A prefix only: "review" is in security-review, not at its start.
    expect(found("review")).toEqual([]);
  });

  test("another name of a command finds it, after those whose own name starts so; a whole name comes first", () => {
    expect(found("cost")).toEqual(["usage"]);
    const list = ["deploy-all", "deploy"].map((name) => ({ name, description: "", source: "project" as const }));
    expect(matching(list, "deploy").map((c) => c.name)).toEqual(["deploy", "deploy-all"]);
    expect(isWhole(FAKE_COMMANDS[5], "Cost")).toBe(true);
    expect(isWhole(FAKE_COMMANDS[5], "cos")).toBe(false);
    expect(isWhole(undefined, "")).toBe(false);
  });

  test("six at a time, the chosen one always among them", () => {
    expect(MAX_ROWS).toBe(6);
    expect(firstRow(0, 0, 9)).toBe(0);
    expect(firstRow(5, 0, 9)).toBe(0);
    expect(firstRow(6, 0, 9)).toBe(1);
    expect(firstRow(8, 1, 9)).toBe(3);
    expect(firstRow(2, 3, 9)).toBe(2);
    expect(firstRow(0, 3, 2)).toBe(0);
  });

  test("where each comes from", () => {
    expect(["builtin", "project", "user", "plugin", "skill"].map(sourceLabel)).toEqual(["built in", "project", "yours", "plugin", "skill"]);
    expect(sourceLabel("other")).toBe("");
  });
});

describe("the keys while it is open", () => {
  const key = (name: string, state = { count: 3, whole: false }, mods = {}) => slashKey({ key: name, ...mods }, state);

  test("Up and Down choose, Tab and Enter fill in, Esc closes; the rest is the field's", () => {
    expect(["ArrowDown", "ArrowUp", "Tab", "Enter", "Escape"].map((k) => key(k))).toEqual(["next", "previous", "fill", "fill", "close"]);
    for (const k of ["a", "/", " ", "Backspace", "ArrowLeft"]) expect(key(k)).toBeNull();
  });

  test("Enter on a name typed in full sends it; Tab still fills it in", () => {
    expect(key("Enter", { count: 1, whole: true })).toBeNull();
    expect(key("Tab", { count: 1, whole: true })).toBe("fill");
  });

  test("with nothing that matches, Enter sends the text and only Esc is the list's", () => {
    expect(NO_MATCH).toBe("No command starts with that. Enter sends it as text.");
    expect(["ArrowDown", "ArrowUp", "Tab", "Enter", "Escape"].map((k) => key(k, { count: 0, whole: false }))).toEqual([null, null, null, null, "close"]);
  });

  test("a key with Shift, Alt, Ctrl or ⌘, or typed into an input method, is not the list's", () => {
    for (const mod of ["shiftKey", "altKey", "ctrlKey", "metaKey", "isComposing"]) for (const k of ["Enter", "Tab", "ArrowDown", "Escape"]) expect(key(k, undefined, { [mod]: true })).toBeNull();
  });
});

describe("the fields", () => {
  const source = (file: string) => readFileSync(join(WEB, file), "utf8");

  test("the pop-up asks for the chosen workspace's commands, the reply for its session's; names and descriptions are text", () => {
    expect(source("prompt.js")).toContain("/api/commands?workspace=");
    expect(source("reply-box.js")).toContain("/api/commands?session=");
    expect(source("slash.js")).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
  });

  test("the reply box takes the keys before the pages' own Enter: it is made above them", () => {
    for (const file of ["chat.js", "dock.js"]) expect(source(file).indexOf("replyBox({")).toBeLessThan(source(file).indexOf('els.text.addEventListener("keydown"'));
  });
});

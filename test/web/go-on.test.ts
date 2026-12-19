// The Continue button of a session that was cut off (src/web/go-on.js, D0109).
import { describe, expect, test } from "bun:test";
import { cutOff, GO_ON, goOnBody } from "../../src/web/go-on.js";
import { glanceOf } from "../../src/web/states.js";

const ts = "2026-12-19T10:00:00.000Z";
const glance = (...events: object[]) => glanceOf(events.map((e, i) => ({ seq: i + 1, ts, ...e })) as never);
const user = { kind: "user", text: "Fix it" };
const call = { kind: "tool_use", toolUseId: "t", name: "Bash", input: {} };

describe("which sessions were cut off", () => {
  test("one that failed, or that the person stopped", () => {
    expect(cutOff({ status: "error" })).toBe(true);
    expect(cutOff({ status: "idle" }, glance(user, { kind: "stopped" }))).toBe(true);
  });
  test("a terminal's that did something and never ended", () => {
    expect(cutOff({ status: "idle" }, glance(user, call))).toBe(true);
    expect(cutOff({ status: "idle" }, glance(user, { kind: "assistant_text", text: "Looking" }))).toBe(true);
  });
  test("not one that finished, is at work, waits, or isn't known", () => {
    expect(cutOff({ status: "idle" }, glance(user, call, { kind: "result", ok: true }))).toBe(false);
    expect(cutOff({ status: "running" }, glance(user, call))).toBe(false);
    expect(cutOff({ status: "waiting_approval" }, glance(user, call))).toBe(false);
    expect(cutOff({ status: "idle" })).toBe(false);
    expect(cutOff({ status: "idle" }, glance(user))).toBe(false);
  });
});

describe("what Continue sends", () => {
  test("a conversation goes on", async () => {
    const never = () => Promise.reject(new Error("not asked"));
    expect(await goOnBody({ id: "a", claudeSessionId: "c" }, false, never)).toEqual({ prompt: GO_ON });
    expect(await goOnBody({ id: "a", claudeSessionId: "c" }, true, never)).toEqual({ prompt: GO_ON, force: true });
  });
  test("without one, the last message is given again, pictures and all", async () => {
    const load = async () => [{ kind: "user", text: "First" }, { kind: "error", message: "no" }, { kind: "user", text: "See [Image #1]", images: ["/a.png"] }, { kind: "error", message: "no" }];
    expect(await goOnBody({ id: "a", claudeSessionId: null }, false, load)).toEqual({ prompt: "See [Image #1]", images: ["/a.png"] });
  });
});

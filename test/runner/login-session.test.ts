// The macOS login session (D0073): a runner from an earlier login is told apart and replaced.
import { describe, expect, test } from "bun:test";
import { staleBecause } from "../../src/cli/runner";
import { loginSession, otherSession, parseAsid } from "../../src/runner/login-session";

const ID_A = "auid=501\nmask.success=0xffffffff\nasid=100272\ntermid_addr.port=0x03000002\nflags=0x2030\n";

describe("the login session", () => {
  test("asid is read from `id -A`, on macOS only", () => {
    expect(parseAsid(ID_A)).toBe("100272");
    expect(parseAsid("auid=501\n")).toBeNull();
    expect(parseAsid(null)).toBeNull();
    expect(loginSession("darwin", () => ID_A)).toBe("100272");
    expect(loginSession("darwin", () => null)).toBeNull();
    expect(loginSession("linux", () => ID_A)).toBeNull();
  });

  test("another session only when both are known and differ", () => {
    expect(otherSession("100272", "100021")).toBe(true);
    expect(otherSession("100272", "100272")).toBe(false);
    // An older runner that doesn't say, another OS, or `id -A` that failed: never a reason to replace it.
    expect(otherSession("100272", null)).toBe(false);
    expect(otherSession("100272", undefined)).toBe(false);
    expect(otherSession(null, "100021")).toBe(false);
  });

  test("cleat start replaces a runner with older code, or from an earlier login session", () => {
    expect(staleBecause({ build: "b1", loginSession: "100021" }, "b1", "100021")).toBeNull();
    expect(staleBecause({ build: "b0", loginSession: "100021" }, "b1", "100021")).toBe("runs older code than this repo's");
    expect(staleBecause({ build: "b1", loginSession: "100021" }, "b1", "100272")).toContain("was started in an earlier macOS login session (100021; this one is 100272)");
    expect(staleBecause({ build: "b1", loginSession: null }, "b1", "100272")).toBeNull();
  });

  test.skipIf(process.platform !== "darwin")("on this Mac, this process has a session", () => {
    expect(loginSession()).toMatch(/^\d+$/);
  });
});

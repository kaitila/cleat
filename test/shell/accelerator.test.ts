// Accelerators compared by the keys they mean (accelerator.ts), and what the shell does with two
// spellings of the same ones: a shortcut that works must not be reported as not registered.
import { describe, expect, test } from "bun:test";
import { keysOf, sameKeys } from "../../shell/src/accelerator";
import { defaultHotkeys, type ShellOs } from "../../shell/src/os";
import { releaseBoth, swapHotkey } from "../../shell/src/prefs";
import { shellReport } from "../../shell/src/report";

/** Electron's shortcuts, as the OS has them: one per set of keys, however it is spelled. */
function shortcuts(os: ShellOs) {
  const held = new Set<string>();
  const calls: string[] = [];
  return {
    calls,
    register(a: string) {
      calls.push(`register ${a}`);
      if (held.has(keysOf(a, os))) return false;
      held.add(keysOf(a, os));
      return true;
    },
    unregister(a: string) {
      calls.push(`unregister ${a}`);
      held.delete(keysOf(a, os));
    },
    isRegistered: (a: string) => held.has(keysOf(a, os)),
  };
}

describe("sameKeys", () => {
  test("order, case, spaces and other names don't matter", () => {
    for (const os of ["macos", "windows", "linux"] as const) {
      expect(sameKeys("Control+Alt+Space", " alt + CTRL+space", os)).toBe(true);
      expect(sameKeys("Option+Return", "Alt+Enter", os)).toBe(true);
      expect(sameKeys("Shift+Esc", "Shift+Escape", os)).toBe(true);
      expect(sameKeys("Meta+K", "Super+K", os)).toBe(true);
      expect(sameKeys("Cmd+K", "Command+K", os)).toBe(true);
    }
  });

  test("Super is Command on a Mac only, and CommandOrControl is each OS's own", () => {
    for (const a of ["Super+S", "Meta+S", "Cmd+S", "CommandOrControl+S", "CmdOrCtrl+S"]) expect(sameKeys(a, "Command+S", "macos")).toBe(true);
    expect(sameKeys("CommandOrControl+S", "Control+S", "macos")).toBe(false);
    for (const os of ["windows", "linux"] as const) {
      expect(sameKeys("CommandOrControl+S", "Ctrl+S", os)).toBe(true);
      expect(sameKeys("Super+S", "Command+S", os)).toBe(false);
      expect(sameKeys("Super+S", "Control+S", os)).toBe(false);
    }
  });

  test("other keys, none, and ones that are not valid are not the same", () => {
    expect(sameKeys("Shift+Super+S", "Shift+Super+C", "macos")).toBe(false);
    expect(sameKeys("Shift+Super+S", "Super+S", "macos")).toBe(false);
    expect(sameKeys(null, null, "macos")).toBe(false);
    expect(sameKeys("Alt+S", null, "macos")).toBe(false);
    expect(sameKeys("Control+Alt+Nope", "Control+Alt+N", "macos")).toBe(false);
  });
});

describe("the shell's hotkeys in another spelling", () => {
  test("a Mac's defaults, then the same keys as Settings records them: nothing is registered again, nothing fails, and all are reported as registered", () => {
    const wanted = { hotkey: "Shift+Super+Space", snipHotkey: "Shift+Super+S", chatHotkey: "Shift+Super+C" };
    const defaults = defaultHotkeys("macos");
    const ops = shortcuts("macos");
    const keys = ["hotkey", "snipHotkey", "chatHotkey"] as const;
    const active = Object.fromEntries(keys.map((k) => [k, swapHotkey(null, defaults[k], ops, "macos").active])) as Record<(typeof keys)[number], string | null>;
    ops.calls.length = 0;
    expect(releaseBoth(active, wanted, "macos")).toBe(false);
    const swapped = keys.map((k) => swapHotkey(active[k], wanted[k], ops, "macos"));
    expect(swapped).toEqual(keys.map((k) => ({ active: wanted[k], failed: null })));
    // Only the chat's keys are other keys than its default's.
    expect(ops.calls).toEqual(["register Shift+Super+C", "unregister Command+Shift+J"]);
    const [hotkey, snipHotkey, chatHotkey] = keys.map((k, i) => ({ wanted: wanted[k], active: swapped[i]!.active }));
    const report = shellReport({ os: "macos", startOnLogin: true, hotkey: hotkey!, snipHotkey: snipHotkey!, chatHotkey: chatHotkey!, dockTransparent: true, screen: "granted" });
    expect(report.hotkeys).toEqual({ hotkey: true, snipHotkey: true, chatHotkey: true });
    // Moved on from the new spelling, the keys are let go.
    expect(swapHotkey("Shift+Super+S", "Alt+S", ops, "macos")).toEqual({ active: "Alt+S", failed: null });
    expect(ops.isRegistered("Command+Shift+S")).toBe(false);
  });

  test("keys that differ on the OS still move, and keys another hotkey holds under another spelling still fail", () => {
    const linux = shortcuts("linux");
    swapHotkey(null, "Control+Alt+S", linux, "linux");
    expect(swapHotkey("Control+Alt+S", "Super+Alt+S", linux, "linux")).toEqual({ active: "Super+Alt+S", failed: null });
    expect(linux.isRegistered("Control+Alt+S")).toBe(false);
    const mac = shortcuts("macos");
    swapHotkey(null, "Command+Shift+Space", mac, "macos");
    swapHotkey(null, "Command+Shift+S", mac, "macos");
    expect(swapHotkey("Command+Shift+Space", "Shift+Super+S", mac, "macos")).toEqual({ active: "Command+Shift+Space", failed: "Shift+Super+S" });
  });

  test("two that trade keys are released first, whatever the spelling; a new spelling alone is no trade", () => {
    const active = { hotkey: "Command+Shift+A", snipHotkey: "Command+Shift+B" };
    expect(releaseBoth(active, { hotkey: "Shift+Super+B", snipHotkey: "Shift+Super+A" }, "macos")).toBe(true);
    expect(releaseBoth(active, { hotkey: "Shift+Super+A", snipHotkey: "Shift+Super+B" }, "macos")).toBe(false);
    expect(releaseBoth(active, { hotkey: "Shift+Super+B", snipHotkey: "Shift+Super+B" }, "macos")).toBe(false);
  });
});

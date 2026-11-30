// Electron accelerators as the keys they mean: one shortcut has many spellings. The defaults say
// "Command+Shift+S" and the Settings page records "Shift+Super+S", the same keys on a Mac. Compared as
// text they differ, and the shell would find its own shortcut taken. No Electron imports here.
import { type ShellOs, shellOs } from "./os";

/** Other names of a modifier or a key, the same on every OS. */
const ALIASES: Record<string, string> = { ctrl: "control", option: "alt", cmd: "command", meta: "super", cmdorctrl: "commandorcontrol", return: "enter", esc: "escape" };

/**
 * An accelerator with one spelling for the same keys on `os`: lower case, each name its usual one, its
 * parts sorted. On a Mac Super is Command, and CommandOrControl is too; elsewhere that is Control.
 * What it doesn't know stays as it is, so one that is not valid equals only itself.
 */
export function keysOf(accelerator: string, os: ShellOs = shellOs()): string {
  return accelerator
    .split("+")
    .map((part) => {
      const name = part.trim().toLowerCase();
      const key = ALIASES[name] ?? name;
      if (key === "commandorcontrol") return os === "macos" ? "command" : "control";
      return key === "super" && os === "macos" ? "command" : key;
    })
    .sort()
    .join("+");
}

/** Whether two accelerators are the same keys on `os`. Null is none, and is never the same as another. */
export function sameKeys(a: string | null, b: string | null, os: ShellOs = shellOs()): boolean {
  return a !== null && b !== null && keysOf(a, os) === keysOf(b, os);
}

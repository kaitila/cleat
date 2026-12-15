// The first-run window (D0079): the runner's welcome page (/welcome) in a window of the shell's, opened
// when the shell first reaches the runner and GET /api/welcome says `open` (the config is new, or the
// agent isn't logged in). Its preload (welcome-preload.ts) gives the page one function, a folder picker:
// the OS's own dialog, its answer turned into the path the runner sees. No Electron imports here.
import type { ShellOs } from "./os";
import { sameOrigin } from "./origin";

export const WELCOME_PATH = "/welcome";
export const WELCOME_API = "/api/welcome";
export const WELCOME_PICK = "cleat:welcome-pick";
/** The preload's bundle, beside main.cjs. */
export const WELCOME_PRELOAD = "welcome-preload.cjs";
export const WELCOME_WINDOW = { width: 640, height: 720 } as const;

export function welcomeUrl(runnerUrl: string): string {
  return new URL(WELCOME_PATH, runnerUrl).href;
}

/** Whether GET /api/welcome's answer asks for the window: `open` true, and nothing else counts. */
export function welcomeWanted(body: unknown): boolean {
  return typeof body === "object" && body !== null && (body as { open?: unknown }).open === true;
}

/** Whether a pick comes from the welcome window's own main frame, on the runner's origin. */
export function acceptedPick(from: { fromWelcome: boolean; mainFrame: boolean; url: string | null }, runnerUrl: string): boolean {
  return from.fromWelcome && from.mainFrame && from.url !== null && sameOrigin(from.url, runnerUrl);
}

/**
 * The folder the OS's dialog gave, as the runner sees it. On macOS and Linux the runner is on the same
 * machine: the path as it is. On Windows the runner is in WSL (`distro`): a drive's folder is under
 * /mnt (C:\code is /mnt/c/code), and \\wsl.localhost\<distro>\home\me (or \\wsl$\…) is /home/me. A
 * folder in another distribution, or on a network share, can't be reached from the runner: an error.
 */
export function runnerPath(os: ShellOs, picked: string, distro: string | null = null): { path: string } | { error: string } {
  if (os !== "windows") return { path: picked };
  const drive = /^([A-Za-z]):[\\/]?(.*)$/.exec(picked);
  if (drive) {
    const rest = drive[2]!.split(/[\\/]+/).filter(Boolean).join("/");
    return { path: `/mnt/${drive[1]!.toLowerCase()}${rest ? `/${rest}` : ""}` };
  }
  const wsl = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)(.*)$/i.exec(picked);
  if (wsl) {
    if (distro === null || wsl[1]!.toLowerCase() !== distro.toLowerCase()) return { error: `that folder is in another WSL distribution (${wsl[1]}): pick one in ${distro ?? "the runner's"}` };
    const rest = wsl[2]!.split(/[\\/]+/).filter(Boolean).join("/");
    return { path: `/${rest}` };
  }
  return { error: "the runner can't reach that folder: pick one on a drive or in WSL" };
}

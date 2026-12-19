// The OS's folder dialog for the first run's Workspaces step (D0079, in the island since D0085): the
// dock's preload gives the page pickFolder(), and the main process answers it with the folder as the
// runner sees it. No Electron imports here.
import type { ShellOs } from "./os";
import { sameOrigin } from "./origin";

export const PICK_FOLDER = "cleat-dock:pick-folder";

/** Whether a pick comes from the dock window's own main frame, on the runner's origin. */
export function acceptedPick(from: { fromDock: boolean; mainFrame: boolean; url: string | null }, runnerUrl: string): boolean {
  return from.fromDock && from.mainFrame && from.url !== null && sameOrigin(from.url, runnerUrl);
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
    if (distro === null || wsl[1]!.toLowerCase() !== distro.toLowerCase()) return { error: `that folder is in another WSL distribution (${wsl[1]}): pick one in ${distro ?? "the one Cleat runs in"}` };
    const rest = wsl[2]!.split(/[\\/]+/).filter(Boolean).join("/");
    return { path: `/${rest}` };
  }
  return { error: "Cleat can't reach that folder: pick one on a drive or in WSL" };
}

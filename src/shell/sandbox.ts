// The sandbox the app keeps its pages in, on Linux (D0094). Where the kernel keeps programs like ours from making
// one (Ubuntu 23.10 and later), Chromium needs its helper, chrome-sandbox, to be root's and setuid. That is seen here
// before the app is started, so that no start fails for it, and asked for once: one file, by name, with sudo. Nothing
// else in the repo runs anything as root but the install script's unzip. Never --no-sandbox.
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CleatError } from "../cli/errors";
import type { Ui } from "../cli/ui";
import type { ShellPaths } from "./paths";
import type { Platform } from "./platform";

/** What this looks at and runs, so the tests stand in for the kernel, the file's owner and sudo. */
export interface SandboxMachine {
  /** A small file's text, or null. */
  read(path: string): string | null;
  /** The file itself, never what a link names; null when there is none. */
  stat(path: string): { file: boolean; uid: number; mode: number; links: number } | null;
  /** Electron's own switch (ELECTRON_DISABLE_SANDBOX), which the person may have set: it then starts without one. */
  off: boolean;
  /** This user's id. */
  uid: number;
  /** sudo's path, or null. */
  sudo: string | null;
  /** Runs a command on this terminal; returns its exit code. */
  run(cmd: string[]): Promise<number>;
  /** The names in a folder; none when it can't be read. */
  list(dir: string): string[];
}

export const MACHINE: SandboxMachine = {
  read: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  },
  stat: (path) => {
    try {
      const s = lstatSync(path);
      return { file: s.isFile(), uid: s.uid, mode: s.mode & 0o7777, links: s.nlink };
    } catch {
      return null;
    }
  },
  get off() {
    return Boolean(process.env.ELECTRON_DISABLE_SANDBOX);
  },
  uid: process.getuid?.() ?? 0,
  get sudo() {
    return Bun.which("sudo");
  },
  run: async (cmd) => {
    const p = Bun.spawn(cmd, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
    return p.exited;
  },
  list: (dir) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  },
};

/** The kernel's settings that keep a program of the person's own from making a sandbox, each with the value that does. */
const KERNEL: [file: string, off: string][] = [
  ["/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "1"],
  ["/proc/sys/kernel/unprivileged_userns_clone", "0"],
  ["/proc/sys/user/max_user_namespaces", "0"],
];

/** The helper, beside the installed Electron. */
export function sandboxFile(paths: ShellPaths): string {
  return join(dirname(paths.electronExe), "chrome-sandbox");
}

const allowed = (s: ReturnType<SandboxMachine["stat"]>) => s !== null && s.file && s.uid === 0 && s.mode === 0o4755;

/** An AppArmor profile somebody wrote for this very Electron: it allows the sandbox without the file. */
function profiled(paths: ShellPaths, m: SandboxMachine): boolean {
  return m.list("/etc/apparmor.d").some((name) => m.read(join("/etc/apparmor.d", name))?.includes(paths.electronExe));
}

/** The kernel's setting that will end the app as it starts, or null when nothing will. */
export function sandboxBlocked(paths: ShellPaths, platform: Platform, m: SandboxMachine = MACHINE): string | null {
  if (platform.layout !== "linux" || m.off || platform.electronFlags().includes("--no-sandbox")) return null;
  const by = KERNEL.find(([file, off]) => m.read(file)?.trim() === off)?.[0];
  if (!by) return null;
  const helper = m.stat(sandboxFile(paths));
  return helper === null || allowed(helper) || profiled(paths, m) ? null : by;
}

/**
 * The one path that may be given to sudo: chrome-sandbox in the app's own folder, resolved, a plain file of this
 * user's (or root's already) with no second name. Null for anything else: a link, or a folder that leads elsewhere.
 */
export function sandboxPath(paths: ShellPaths, m: SandboxMachine = MACHINE): string | null {
  const file = sandboxFile(paths);
  const s = m.stat(file);
  if (!s || !s.file || s.links !== 1 || (s.uid !== m.uid && s.uid !== 0)) return null;
  try {
    const real = realpathSync(file);
    return real === join(realpathSync(paths.app), file.slice(paths.app.length + 1)) ? real : null;
  } catch {
    return null;
  }
}

/** The failure of an app whose sandbox is blocked: the command that allows it, when the file is one to allow. */
export function sandboxError(paths: ShellPaths, details: string, m: SandboxMachine = MACHINE): CleatError {
  const message = "this Linux blocks the sandbox the app keeps its pages in";
  const file = sandboxFile(paths);
  if (allowed(m.stat(file))) return new CleatError("shell-start", message, details, "Its file is allowed already, so something else stops it: a disk mounted nosuid does. The page below has more.");
  if (!sandboxPath(paths, m)) return new CleatError("shell-start", message, details, `The file that makes it, chrome-sandbox, isn't the one Cleat put there. Delete ${paths.app}, then try again.`);
  const name = `"${file.replace(new RegExp(`^${homedir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`), "$HOME/")}"`;
  return new CleatError(
    "shell-start",
    message,
    details,
    "The command below allows it for Cleat alone: it lets one file, chrome-sandbox, run as root. It asks for your password.",
    `sudo chown root ${name} && sudo chmod 4755 ${name}`,
  );
}

/**
 * Before the app starts: where its sandbox is blocked, says which one file is to be allowed and why, asks once, and
 * runs the two commands on it. Nothing is asked without a terminal, without sudo, or for a file that isn't ours: the
 * start then fails with sandboxError, which has the commands. Returns whether the app may start.
 */
export async function allowSandbox(ui: Pick<Ui, "line" | "mark" | "c" | "yes">, paths: ShellPaths, platform: Platform, m: SandboxMachine = MACHINE): Promise<boolean> {
  if (!sandboxBlocked(paths, platform, m)) return true;
  const file = sandboxPath(paths, m);
  const { sudo } = m;
  if (!file || !sudo) return false;
  const yes = await ui.yes("Allow that one file? It takes your password", [
    "",
    "The app keeps its pages in a sandbox, which this Linux allows only if one file, chrome-sandbox, may run as root.",
  ]);
  if (!yes) {
    if (yes === false) ui.line();
    return false;
  }
  const ran = (await m.run([sudo, "chown", "root", file])) === 0;
  // Looked at again: between the two, only root could have changed what is root's.
  const ours = ran && sandboxPath(paths, m) === file && m.stat(file)?.uid === 0;
  if (ours) await m.run([sudo, "chmod", "4755", file]);
  ui.line();
  const done = allowed(m.stat(file));
  if (done) ui.line(`${ui.mark("ok")} Sandbox allowed${ui.c.dim(" · chrome-sandbox, and nothing else")}`);
  return done;
}

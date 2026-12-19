// Installing, starting and stopping the shell: the Windows shell from WSL, or the shell on this machine (macOS, Linux).
// What differs per layout comes from ./platform.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DOCK_PRELOAD } from "../../shell/src/dock";
import { CleatError } from "../cli/errors";
import { fetchElectron } from "./electron-fetch";
import type { LoginResult } from "../../shell/src/login";
import { POPUP_PRELOAD } from "../../shell/src/popup";
import { SNIP_PRELOAD } from "../../shell/src/snip";
import { DEFAULT_SETTINGS, parseSettings, PID_FILE, withRunnerUrl, withWsl } from "../../shell/src/settings";
import type { WslSettings } from "../../shell/src/wsl";
import { migrateShell } from "./legacy";
import { REPO, SHELL_SRC, type ShellPaths } from "./paths";
import { sandboxBlocked, sandboxError, sandboxFile } from "./sandbox";
import { autostartEntry, autostartFile, currentPlatform, type LocalRunner, type Platform, platformFor, type RunnerLocation, windowsPidAlive } from "./platform";

export { windowsPidAlive };

export const BUNDLE = "main.cjs";

/** One entry point bundled into one CommonJS file in outDir. Electron stays a require(). */
async function bundle(entry: string, outDir: string, name: string): Promise<string> {
  const result = await Bun.build({
    entrypoints: [join(SHELL_SRC, "src", entry)],
    target: "node",
    format: "cjs",
    external: ["electron"],
  });
  const output = result.outputs[0];
  if (!result.success || !output) throw new Error(`bundling ${entry} failed:\n${result.logs.join("\n")}`);
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, name);
  // bun heads each module with its path from the folder the command runs in: without those lines the same
  // source gives the same bytes from anywhere, and `up` doesn't restart the app for nothing (isCurrent).
  await Bun.write(file, (await output.text()).replace(/^\/\/ \S.*\.[cm]?[jt]s\n/gm, ""));
  return file;
}

/**
 * Bundles the shell into outDir: main.ts as main.cjs, and the dock's and the snip's preload
 * scripts as their own files beside it, since Electron loads a preload by path. Returns main.cjs's path.
 */
export async function buildShell(outDir: string): Promise<string> {
  await bundle("dock-preload.ts", outDir, DOCK_PRELOAD);
  await bundle("snip-preload.ts", outDir, SNIP_PRELOAD);
  await bundle("popup-preload.ts", outDir, POPUP_PRELOAD);
  return bundle("main.ts", outDir, BUNDLE);
}

/** The Electron version shell/package.json pins. */
export function wantedElectron(): string {
  return JSON.parse(readFileSync(join(SHELL_SRC, "package.json"), "utf8")).devDependencies.electron;
}

/** The version of the Electron installed in the app folder, or null. */
export function installedElectron(paths: ShellPaths): string | null {
  const versionFile = join(paths.app, "node_modules", "electron", "dist", "version");
  if (!existsSync(paths.electronExe) || !existsSync(versionFile)) return null;
  return readFileSync(versionFile, "utf8").trim().replace(/^v/, "");
}

/** Throws when the shell cannot be installed or run on this layout: windows-wsl without the Windows disk, or (to start it) Linux without a display. */
function needPlatform(platform: Platform, starting: boolean): void {
  const why = platform.layout === "linux" && !starting ? null : platform.unavailable();
  if (why) throw new Error(why);
}

/** Copies the bundle and package.json into the shell's folder, and installs Electron there for the shell's OS unless the pinned version already is. */
export async function install(paths?: ShellPaths, log: (line: string) => void = console.log, platform: Platform = currentPlatform()): Promise<void> {
  needPlatform(platform, false);
  const home = platform.shellPaths();
  paths ??= home;
  // Into the layout's own folder (not the self-test's): a shell installed under the old name moves first (legacy.ts).
  if (paths.home === home.home) {
    await migrateShell({ now: paths, userData: dirname(platform.settingsFile()), platform, log, stopOld: (old, pid) => stopAndWait(old, pid, undefined, platform) });
  }
  mkdirSync(paths.app, { recursive: true });
  await buildShell(paths.app);
  copyFileSync(join(SHELL_SRC, "package.json"), join(paths.app, "package.json"));
  log(`bundle: ${join(paths.app, BUNDLE)}, ${DOCK_PRELOAD}, ${SNIP_PRELOAD} and ${POPUP_PRELOAD}`);
  const wanted = wantedElectron();
  if (installedElectron(paths) === wanted) {
    log(`Electron ${wanted} is already installed`);
    return;
  }
  log(`installing Electron ${wanted} for ${platform.os} (a download of about 110 MB the first time)`);
  // From Electron's GitHub release, checked against its SHASUMS256.txt: no npm or Node (D0045). For windows-wsl, the Windows build, written to the Windows disk from WSL.
  await fetchElectron(wanted, platform.electronTarget, paths.app, { log });
  if (installedElectron(paths) !== wanted) throw new Error(`Electron ${wanted} is not at ${paths.electronExe} after the install`);
  log(`Electron ${wanted}: ${paths.electronExe}`);
}

/** True when Electron and every bundle are in the app folder. An install from before the dock or the snip lacks a preload, and counts as not installed. */
export function isInstalled(paths: ShellPaths): boolean {
  return existsSync(paths.electronExe) && [BUNDLE, DOCK_PRELOAD, SNIP_PRELOAD, POPUP_PRELOAD].every((name) => existsSync(join(paths.app, name)));
}

/** The files an install writes into the app folder, besides Electron. */
const INSTALLED_FILES = [BUNDLE, DOCK_PRELOAD, SNIP_PRELOAD, POPUP_PRELOAD, "package.json"];

function same(a: string, b: string): boolean {
  return existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b));
}

/**
 * True when the app folder holds exactly what `shell install` would write now: the same bundles, the
 * same package.json and the pinned Electron. False after a pull that changed `shell/src/`, so `up`
 * installs again instead of starting the old bundle.
 */
export async function isCurrent(paths: ShellPaths): Promise<boolean> {
  if (!isInstalled(paths) || installedElectron(paths) !== wantedElectron()) return false;
  const fresh = mkdtempSync(join(tmpdir(), "cleat-shell-bundle-"));
  try {
    await buildShell(fresh);
    copyFileSync(join(SHELL_SRC, "package.json"), join(fresh, "package.json"));
    return INSTALLED_FILES.every((name) => same(join(fresh, name), join(paths.app, name)));
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}

function needInstalled(paths: ShellPaths, platform: Platform): void {
  needPlatform(platform, true);
  if (!isInstalled(paths)) throw new Error("the shell is not installed: run `cleat shell install`");
}

/** Where the runner lives in WSL, for the Windows shell to start it: this distribution, this repo and the bun running this command. */
export function runnerLocation(env: Record<string, string | undefined> = process.env, repo = REPO, bun = process.execPath): WslSettings | undefined {
  const location = platformFor("windows-wsl").runnerLocation(env, repo, bun);
  return location?.kind === "wsl" ? location.wsl : undefined;
}

/** The settings file's text with `runner` set to a local runner and everything else kept, as withWsl does: text that is not a JSON object starts from the defaults. */
export function withLocalRunner(text: string | null, runner: LocalRunner): string {
  let raw: unknown = null;
  try {
    raw = JSON.parse(text ?? "");
  } catch {
    // Missing or broken: the defaults.
  }
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : DEFAULT_SETTINGS;
  return JSON.stringify({ ...o, runner }, null, 2) + "\n";
}

/**
 * Writes where the runner lives into the shell's settings file, keeping what else is there: `wsl` for the
 * Windows shell (a WslSettings, as before), or `runner: { kind: "local", repo, bun }` for a shell on this
 * machine, which starts the runner itself as a detached child process. Returns false when there is nothing usable to write.
 */
export function writeRunnerLocation(file?: string, location?: WslSettings | RunnerLocation | null, log: (line: string) => void = console.log, platform: Platform = currentPlatform()): boolean {
  file ??= platform.settingsFile();
  const where = location === undefined ? (platform.runnerLocation() ?? null) : location;
  if (!where) {
    log(
      platform.layout === "windows-wsl"
        ? "WSL_DISTRO_NAME is not set, or the repo's or bun's path is unusable: the shell will not be able to start the runner itself"
        : "the repo's or bun's path is unusable: the shell will not be able to start the runner itself",
    );
    return false;
  }
  const wsl = !("kind" in where) ? where : where.kind === "wsl" ? where.wsl : null;
  const local = "kind" in where && where.kind === "local" ? where : null;
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  const after = wsl ? withWsl(before, wsl) : withLocalRunner(before, local!);
  if (after !== before) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, after);
    const r = wsl ?? local!;
    log(`settings: ${file} (the shell starts the runner with ${r.bun} ${join(r.repo, "src", "cli.ts")} start${wsl ? `, in ${wsl.distro}` : ""})`);
  }
  return true;
}

const electronCmd = (paths: ShellPaths, args: string[], platform: Platform) => [paths.electronExe, ...platform.electronFlags(), platform.appArg(paths.app), ...args];

/** The installed Electron on the app folder with extra arguments, run from the app folder (for windows-wsl, a Windows folder). */
export function electron(paths: ShellPaths, args: string[], detached = false, platform: Platform = currentPlatform()) {
  needInstalled(paths, platform);
  return Bun.spawn(electronCmd(paths, args, platform), { cwd: paths.app, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached });
}

/** How long `startAndWait` waits for the shell to say it is up, or to end. */
const UP_MS = 20_000;

/**
 * Starts the shell, with the pop-up or without, and waits until it is up (its pid file), so that "started" is true.
 * Without the pop-up, one that runs already is left alone: a second start would open its chat. Throws a CleatError with
 * why when the new one ends at once. One that says nothing in time is taken to be on its way.
 */
export async function startAndWait(open: boolean, platform: Platform = currentPlatform(), ms = UP_MS): Promise<void> {
  const paths = platform.shellPaths();
  const file = pidFile(platform.settingsFile());
  const up = () => {
    const pid = existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : NaN;
    return Number.isSafeInteger(pid) && pid > 0 && platform.pidAlive(pid);
  };
  if (!open && up()) return;
  needInstalled(paths, platform);
  // Seen before it is started: a start that ends for this leaves a crash report behind.
  const blocked = sandboxBlocked(paths, platform);
  if (blocked) throw sandboxError(paths, `${blocked} is set, and ${sandboxFile(paths)} is not root's with mode 4755`);
  const args = open ? ["--prompt"] : [];
  const p = electron(paths, args, true, platform);
  p.unref();
  // Ended well: it handed the pop-up to the shell that runs already.
  const ended = () => p.exitCode !== null || p.signalCode !== null;
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(150)) {
    if (p.exitCode === 0) return;
    if (ended()) throw await whyEnded(paths, platform, p.exitCode ?? p.signalCode);
    if (up()) return;
  }
}

/** Runs a shell that ended at once again, to read what it says: nothing listened the first time. */
async function whyEnded(paths: ShellPaths, platform: Platform, code: number | string | null): Promise<CleatError> {
  const p = Bun.spawn(electronCmd(paths, [], platform), { cwd: paths.app, stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: 8_000 });
  const said = await new Response(p.stderr).text().catch(() => "");
  if (/No usable sandbox|setuid sandbox|SUID sandbox/i.test(said)) return sandboxError(paths, said);
  return new CleatError("shell-start", ...startProblem(said, code));
}

/** What Electron said when it ended at once, as [what happened, the details, what to do]. A blocked sandbox is sandboxError's. */
export function startProblem(said: string, code: number | string | null): [message: string, details: string, hint?: string] {
  const library = /error while loading shared libraries: ([^:\s]+)/.exec(said)?.[1];
  if (library) return [`this machine has no ${library}, which the app needs`, said, "Install it with your package manager. The page below has the line for Ubuntu and Debian."];
  if (/Missing X server|cannot open display|Failed to connect to Wayland|Unable to open X display/i.test(said)) return ["there is no display it can open on", said, "Run this in a terminal on the desktop itself."];
  return [`it ended at once (${code})`, said];
}

/**
 * Removes what `shell install` and the shell wrote: the app folder (Electron and the bundles), the shell's
 * own user data folder (its settings and pid file), and the shell's home when nothing else is left in it.
 * On macOS and Linux the home is also the default data folder, so only an empty one goes. Returns what was removed.
 */
export function removeShell(paths?: ShellPaths, platform: Platform = currentPlatform()): string[] {
  paths ??= platform.shellPaths();
  const removed: string[] = [];
  const userData = dirname(platform.settingsFile());
  for (const dir of [paths.app, userData]) {
    if (!existsSync(dir)) continue;
    rmSync(dir, { recursive: true, force: true });
    removed.push(dir);
  }
  try {
    if (existsSync(paths.home) && readdirSync(paths.home).every((f) => f === "login-result.json")) {
      rmSync(paths.home, { recursive: true, force: true });
      removed.push(paths.home);
    }
  } catch {
    // A home that cannot be read is left.
  }
  return removed;
}

/** Asks the running shell to quit: a second copy hands it --quit and exits. Does nothing when none runs. */
export async function stop(paths?: ShellPaths, platform: Platform = currentPlatform()): Promise<void> {
  paths ??= platform.shellPaths();
  // An app that can't start isn't running either, and asking it would only end in a crash report.
  if (sandboxBlocked(paths, platform)) return;
  await electron(paths, ["--quit"], false, platform).exited;
}

/** How long `stopAndWait` waits for the shell's process to end. */
const QUIT_MS = 10_000;

/**
 * Asks the running shell to quit and waits until its process has ended, so files can be replaced and
 * a new shell can take the single-instance lock. The shell writes its pid beside its settings; a shell
 * from before that is given two seconds. `pidFile` is that file (for windows-wsl, as a WSL path).
 */
export async function stopAndWait(paths: ShellPaths, pidFile: string, alive?: (pid: number) => boolean, platform: Platform = currentPlatform()): Promise<void> {
  const isAlive = alive ?? platform.pidAlive;
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").trim()) : NaN;
  await stop(paths, platform);
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    await Bun.sleep(2000);
    return;
  }
  const end = Date.now() + QUIT_MS;
  while (Date.now() < end && isAlive(pid)) await Bun.sleep(200);
  rmSync(pidFile, { force: true });
}

/**
 * Points the app at the runner's address (its settings file's `runnerUrl`), which the config's port decides. An app that
 * runs read the file when it started, so it is stopped, for the caller to start again: returns true then. One that
 * can't be started again from here (no display) is left as it is, file and all, for the next start on the desktop. A
 * file that names another machine is the person's own doing, and is left too.
 */
export async function followRunner(url: string, platform: Platform = currentPlatform()): Promise<boolean> {
  const file = platform.settingsFile();
  if (!existsSync(file)) return false;
  const before = readFileSync(file, "utf8");
  const old = parseSettings(before).runnerUrl;
  if (old === new URL(url).origin || !["127.0.0.1", "localhost"].includes(new URL(old).hostname)) return false;
  const pids = pidFile(file);
  const pid = existsSync(pids) ? Number(readFileSync(pids, "utf8").trim()) : NaN;
  const running = Number.isSafeInteger(pid) && pid > 0 && platform.pidAlive(pid);
  if (running && platform.unavailable()) return false;
  writeFileSync(file, withRunnerUrl(before, url));
  if (running) await stopAndWait(platform.shellPaths(), pids, undefined, platform);
  return running;
}

/** The shell's pid file (for windows-wsl, as a WSL path): beside its settings file. */
export function pidFile(settings = currentPlatform().settingsFile()): string {
  return join(dirname(settings), PID_FILE);
}

/**
 * Start on login. Windows and macOS: runs the shell's exe with --login on|off|status and returns what it
 * wrote; `on` and `off` change this user's login items. Linux: writes or removes an XDG autostart file.
 * `status` only reads.
 */
export async function login(action: "on" | "off" | "status", paths?: ShellPaths, platform: Platform = currentPlatform()): Promise<LoginResult> {
  paths ??= platform.shellPaths();
  if (platform.login === "xdg-autostart") return autostart(action, paths, platform);
  const resultFile = join(paths.home, "login-result.json");
  rmSync(resultFile, { force: true });
  const shell = electron(paths, ["--login", action, "--login-result", platform.appArg(resultFile)], false, platform);
  const timer = setTimeout(() => shell.kill(), 30_000);
  await shell.exited;
  clearTimeout(timer);
  try {
    if (!existsSync(resultFile)) throw new Error("the shell wrote no answer: an older bundle may be installed (run `cleat shell install`)");
    const result = JSON.parse(readFileSync(resultFile, "utf8")) as LoginResult;
    if (result.error || typeof result.openAtLogin !== "boolean") throw new Error(`the shell could not ${action === "status" ? "read" : "set"} start on login: ${result.error}`);
    return result;
  } finally {
    rmSync(resultFile, { force: true });
  }
}

/**
 * Start on login for the linux layout: an XDG autostart file that runs the installed Electron on the app
 * folder, as `shell start` does. `on` needs the shell installed; `off` removes the file; `status` only reads.
 */
export function autostart(action: "on" | "off" | "status", paths: ShellPaths, platform: Platform, file = autostartFile()): LoginResult {
  if (action === "on") {
    if (!isInstalled(paths)) throw new Error("the shell is not installed: run `cleat shell install`");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, autostartEntry(paths.electronExe, [...platform.electronFlags(), platform.appArg(paths.app)]));
  } else if (action === "off") {
    rmSync(file, { force: true });
  }
  return { openAtLogin: existsSync(file), error: null };
}

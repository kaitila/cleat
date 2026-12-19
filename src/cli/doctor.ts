// `cleat doctor`: which layout this is, and whether each prerequisite and part is there, each with a one-line fix.
// The probes are passed in, so tests check the report without the machine's own git or Claude Code.
import { existsSync, readFileSync } from "node:fs";
import { claudeBinary } from "../runner/agent-claude";
import { codexBinary } from "../runner/agent-codex";
import { claudeLogin, codexLogin, type CommandRun, KEYCHAIN_PROBE, keychainVerdict, type LoginAnswer, needsKeychain } from "../runner/agent-status";
import type { AgentsResponse } from "../shared/protocol";
import { loadConfig } from "../runner/config";
import { isInstalled, login, pidFile } from "../shell/install";
import { autostartFile, autostartOn, currentPlatform, type Layout, type Platform } from "../shell/platform";
import { runnerUrl } from "./runner";
import { makeUi, termOf, type State, type Ui } from "./ui";

type Env = Record<string, string | undefined>;
type Log = (line: string) => void;

export interface Check {
  name: string;
  ok: boolean;
  /** Something needed: doctor exits 1 when it is not ok. The rest are parts `cleat up` brings up. */
  needed: boolean;
  /** What was found: a version, a path, or why it is missing. */
  detail: string;
  /** One line: what to do when it is not ok. */
  fix: string;
  /** Not a fault but a step the person hasn't taken yet: signing in. `fix` is how. */
  later?: boolean;
}

/** What doctor asks the machine. */
export interface Probes {
  /** The first line a command prints, or null when it cannot be run or fails. */
  output(cmd: string[]): string | null;
  /**
   * What running a command did: its exit code, all it printed, how long and whether it timed out.
   * The login checks read it, as a logout and a failure both exit non-zero (D0073). Without it, it is
   * made from `output`.
   */
  run?(cmd: string[]): CommandRun;
  /** The runner's own GET /api/agents at this URL, or null when it doesn't answer. Without it, not asked. */
  runnerAgents?(url: string): Promise<AgentsResponse | null>;
  /** The config's path, or the error reading it gave. */
  config(): { ok: true; path: string } | { ok: false; error: string };
  /** The runner's URL when one answers. */
  runner(): Promise<string | null>;
  shellInstalled(): boolean;
  /** The running shell's pid, or null when none runs. */
  shellPid(): number | null;
  /** Whether the shell starts at login; null when it cannot be told. */
  login(): Promise<boolean | null>;
  /** The codex binary the runner's Codex agent runs (agent-codex.ts codexBinary), or null when it isn't installed. */
  codex(): string | null;
  /** The Claude Code the runner runs: the Agent SDK's own (agent-claude.ts claudeBinary). Without it, or without this probe, `claude` on the PATH. */
  claude?(): string | null;
  /**
   * Runs these commands at once, in the background, so that `output` answers them from what they printed:
   * a spinner keeps turning while they run. Optional; without it `output` runs each when asked.
   */
  warm?(cmds: string[][]): Promise<void>;
}

/** The commands each prerequisite runs, by its name: what `warm` is given before the check. */
export function commandsFor(name: string, codex: string | null = null, claude = "claude"): string[][] {
  const all: Record<string, string[][]> = {
    git: [["git", "--version"]],
    bun: [],
    "Claude Code": [[claude, "--version"]],
    "Claude Code sign-in": [[claude, "auth", "status"]],
    Codex: codex ? [[codex, "--version"]] : [],
    "Codex sign-in": codex ? [[codex, "login", "status"]] : [],
  };
  return all[name] ?? [];
}

/** Every command the prerequisites and Codex's checks run. */
export function allCommands(codex: string | null, claude = "claude"): string[][] {
  return ["git", "Claude Code", "Claude Code sign-in", "Codex", "Codex sign-in"].flatMap((n) => commandsFor(n, codex, claude));
}

/** The Claude Code command the checks run: the Agent SDK's own, else `claude` on the PATH. */
export function claudeCommand(probes: Pick<Probes, "claude">): string {
  return probes.claude?.() ?? "claude";
}

const LAYOUT_WORDS: Record<Layout, string> = {
  "windows-wsl": "the runner in WSL, the shell on Windows",
  macos: "the runner and the shell on this Mac",
  linux: "the runner and the shell on this machine",
};

function gitFix(layout: Layout): string {
  return layout === "macos" ? "install git: `xcode-select --install`, or `brew install git`" : "install git: `sudo apt install git` (or your distribution's package)";
}

/**
 * The prerequisites: bun (this process), Claude Code and its login, and git (optional: only a git checkout
 * needs it, to update). No Node or npm: Electron comes from its release (D0045). Claude Code is the Agent SDK's
 * own, which `bun install` brings; `claude` on the PATH is used only when that one is missing.
 * Setup checks these before it asks anything.
 */
export function prerequisites(platform: Platform, probes: Pick<Probes, "output" | "claude" | "run">): Check[] {
  const out: Check[] = [];
  const add = (c: Check) => out.push(c);

  const git = probes.output(["git", "--version"]);
  add({ name: "git", ok: git !== null, needed: false, detail: git ?? "not found: needed only to update a git checkout", fix: gitFix(platform.layout) });

  add({ name: "bun", ok: true, needed: true, detail: `${Bun.version} (${process.execPath})`, fix: "install bun: https://bun.sh" });

  const cmd = claudeCommand(probes);
  const claude = probes.output([cmd, "--version"]);
  add({
    name: "Claude Code",
    ok: claude !== null,
    needed: true,
    detail: claude === null ? "not found" : cmd === "claude" ? claude : `${claude}, the Agent SDK's`,
    fix: "`cleat update` installs it again with the app (the Agent SDK brings Claude Code)",
  });

  if (claude !== null) {
    const answer = loginAnswer(probes, platform, claudeLogin(runOf(probes, [cmd, "auth", "status"])));
    add(loginCheck("Claude Code sign-in", true, answer, "sign in from the notch, or with `cleat login`"));
  }
  return out;
}

/**
 * A command's whole run: the `run` probe's, or made from `output` (which says only what a command
 * printed when it exited with 0) where there is no `run`.
 */
function runOf(probes: Pick<Probes, "output" | "run">, cmd: string[]): CommandRun {
  if (probes.run) return probes.run(cmd);
  const said = probes.output(cmd);
  return { cmd, code: said === null ? 1 : 0, stdout: said ?? "", stderr: "", ms: 0, timedOut: false, error: null };
}

/** An "out" on macOS stands only when this process can reach the keychain (D0073). */
function loginAnswer(probes: Pick<Probes, "output" | "run">, platform: Platform, answer: LoginAnswer): LoginAnswer {
  return needsKeychain(answer, platform.layout === "macos" ? "darwin" : "linux") ? keychainVerdict(answer, runOf(probes, KEYCHAIN_PROBE)) : answer;
}

/** A login check: logged in, not logged in (with how to log in), or couldn't check (with why: not the same as logged out). */
function loginCheck(name: string, needed: boolean, answer: LoginAnswer, logIn: string): Check {
  if (answer.login === "in") return { name, ok: true, needed, detail: answer.detail, fix: "" };
  // Not a fault: sessions wait for it, and nothing else does.
  if (answer.login === "out") return { name, ok: false, needed: false, later: true, detail: "not signed in yet", fix: logIn };
  return { name, ok: false, needed, detail: `couldn't check: ${answer.reason}`, fix: "not the same as signed out: run `cleat doctor` again, and if it says the same, the reason above names what failed" };
}

/** Codex, the second agent (docs/agents.md), and its login: optional, as sessions run on Claude Code unless the config says codex. */
export function codexChecks(probes: Pick<Probes, "output" | "codex" | "run">, platform?: Platform): Check[] {
  const out: Check[] = [];
  const codex = probes.codex();
  const codexVersion = codex === null ? null : probes.output([codex, "--version"]);
  out.push({ name: "Codex", ok: codexVersion !== null, needed: false, detail: codexVersion ?? "not installed", fix: "`cleat update` installs it again with the app (the Codex SDK brings it); only needed for sessions on Codex" });
  if (codexVersion !== null) {
    const run = runOf(probes, [codex!, "login", "status"]);
    let answer = codexLogin(run);
    // The detail as Codex says it, capital and all.
    if (answer.login === "in") answer = { ...answer, detail: (run.stdout.trim() || run.stderr.trim()).split("\n")[0]!.trim() };
    out.push(loginCheck("Codex sign-in", false, platform ? loginAnswer(probes, platform, answer) : answer, "`cleat login codex`, only for sessions on Codex"));
  }
  return out;
}

/**
 * What the runner itself finds (GET /api/agents), where it differs from what this process found: the
 * runner is what starts sessions, and a runner left from an earlier login can't see a login this
 * terminal sees (D0073). Not needed: doctor's own checks say whether the machine is ready.
 */
export function runnerLoginChecks(own: Check[], agents: AgentsResponse | null): Check[] {
  if (!agents) return [];
  const out: Check[] = [];
  for (const [agent, name] of [["claude", "Claude Code sign-in"], ["codex", "Codex sign-in"]] as const) {
    const theirs = agents.agents.find((a) => a.agent === agent);
    const mine = own.find((c) => c.name === name);
    if (!theirs || !theirs.installed || !mine?.ok || theirs.loggedIn) continue;
    const found = theirs.login === "unknown" ? `couldn't check: ${theirs.reason ?? "no reason given"}` : "not signed in";
    // This process sees the login and the runner doesn't: a runner started here sees what this process sees.
    out.push({ name: `runner: ${name}`, ok: false, needed: false, detail: `the runner finds ${found}`, fix: "`cleat restart`, which starts it again from here" });
  }
  return out;
}

/** Every check, in the order doctor prints them. */
export async function checks(platform: Platform, probes: Probes, env: Env = process.env): Promise<Check[]> {
  const out: Check[] = prerequisites(platform, probes);
  const add = (c: Check) => out.push(c);

  const config = probes.config();
  add({ name: "config", ok: config.ok, needed: true, detail: config.ok ? config.path : config.error, fix: "correct the config file (README, \"Config\")" });

  const unavailable = platform.unavailable(env);
  if (platform.layout === "windows-wsl") {
    add({ name: "Windows", ok: unavailable === null, needed: true, detail: unavailable ?? "the Windows disk is at /mnt/c", fix: "run cleat inside WSL 2, with the Windows disk mounted at /mnt/c" });
  } else if (platform.layout === "linux") {
    add({ name: "display", ok: unavailable === null, needed: false, detail: unavailable ?? (env.WAYLAND_DISPLAY ? `WAYLAND_DISPLAY=${env.WAYLAND_DISPLAY}` : `DISPLAY=${env.DISPLAY}`), fix: "run cleat from a desktop session: the shell needs a display" });
  }

  out.push(...codexChecks(probes, platform));

  const url = config.ok ? await probes.runner() : null;
  add({ name: "runner", ok: url !== null, needed: false, detail: url ? `running at ${url}` : "not running", fix: "`cleat start` (or `cleat up`)" });
  if (url && probes.runnerAgents) out.push(...runnerLoginChecks(out, await probes.runnerAgents(url)));

  const installed = probes.shellInstalled();
  // windows-wsl asks Windows for the folder: without Windows there is none to name.
  let folder: string;
  try {
    folder = platform.shellPaths().app;
  } catch {
    folder = "the shell's folder (Windows could not be asked)";
  }
  add({ name: "shell installed", ok: installed, needed: false, detail: installed ? folder : `not in ${folder}`, fix: "`cleat shell install` (or `cleat up`)" });

  const pid = installed ? probes.shellPid() : null;
  add({ name: "shell running", ok: pid !== null, needed: false, detail: pid !== null ? `pid ${pid}` : "not running", fix: "`cleat shell start` (or `cleat up`)" });

  const onAtLogin = installed ? await probes.login() : null;
  add({
    name: "start at login",
    ok: onAtLogin === true,
    needed: false,
    detail: onAtLogin === null ? (installed ? "could not be read" : "the shell is not installed") : onAtLogin ? (platform.login === "xdg-autostart" ? `on (${autostartFile(env)})` : "on") : "off",
    fix: "`cleat shell login on`",
  });
  return out;
}

/** The line naming the layout. */
export function layoutLine(platform: Platform): string {
  return `layout: ${platform.layout} (${LAYOUT_WORDS[platform.layout]})`;
}

/** The mark a check gets: a tick when it is there, a cross when something needed is not, a dash for the rest. */
export function stateOf(c: Check): State {
  return c.ok ? "ok" : c.needed ? "fail" : "skip";
}

/** One line per check, names in a column, and under each that is not ok its fix. */
export function checkLines(list: Check[], ui: Pick<Ui, "mark" | "c">, indent = ""): string[] {
  const pad = Math.max(...list.map((c) => c.name.length)) + 2;
  const lines: string[] = [];
  for (const c of list) {
    lines.push(`${indent}${ui.mark(stateOf(c))} ${c.name.padEnd(pad)}${c.ok ? c.detail : ui.c.dim(c.detail)}`);
    if (!c.ok) lines.push(`${indent}  ${" ".repeat(pad)}${ui.c.dim(c.later ? "next:" : "fix:")} ${c.fix}`);
  }
  return lines;
}

/** The summary line: everything needed is there, or what is missing. */
export function summary(list: Check[], ui: Pick<Ui, "mark">): string {
  const missing = list.filter((c) => c.needed && !c.ok);
  // Sessions need one agent signed in: with neither, that is the next thing to do, and nothing is wrong.
  const logins = list.filter((c) => c.name === "Claude Code sign-in" || c.name === "Codex sign-in");
  const next = logins.length > 0 && logins.every((c) => c.later) ? ". Next, sign in" : "";
  return missing.length === 0 ? `${ui.mark("ok")} everything needed is there${next}` : `${ui.mark("fail")} missing: ${missing.map((c) => c.name).join(", ")}`;
}

/** The report's lines: the layout, then one line per check and, under each that is not ok, its fix, then the summary. */
export function report(platform: Platform, list: Check[], ui: Pick<Ui, "mark" | "c"> = makeUi()): string[] {
  return [ui.c.bold(layoutLine(platform)), "", ...checkLines(list, ui), "", summary(list, ui)];
}

/** What `doctor --json` prints: the layout, whether everything needed is there, and every check. */
export function reportJson(platform: Platform, list: Check[]): string {
  return JSON.stringify({ layout: platform.layout, ok: !list.some((c) => c.needed && !c.ok), checks: list }, null, 2);
}

/** What a command printed: its first line, or a JSON answer whole on one line; null when it cannot be run or fails. */
function firstOf(stdout: string, stderr: string): string {
  // Some answer on stderr only (`codex login status`).
  const text = stdout.trim() || stderr.trim();
  // A JSON answer (claude auth status) is kept whole, on one line.
  return text.startsWith("{") ? text.replace(/\s+/g, " ") : (text.split("\n")[0] ?? "");
}

const DOCTOR_TIMEOUT_MS = 20_000;

/** A command that could not be started: not found, or the spawn failed. */
const notStarted = (cmd: string[], error: string, ms = 0): CommandRun => ({ cmd, code: null, stdout: "", stderr: "", ms, timedOut: false, error });

/** Runs a command without blocking: the event loop (and a spinner) keeps going while it runs. */
export async function runAsync(cmd: string[]): Promise<CommandRun> {
  const exe = Bun.which(cmd[0]!);
  if (!exe) return notStarted(cmd, "not found");
  const start = Date.now();
  try {
    const p = Bun.spawn([exe, ...cmd.slice(1)], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: DOCTOR_TIMEOUT_MS });
    const streams = Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    const code = await p.exited;
    const timedOut = p.signalCode !== null && Date.now() - start >= DOCTOR_TIMEOUT_MS;
    // A child of the command can hold the pipes after it ended (agent-status.ts runCommand): read for a moment more at most.
    const grace = new Promise<null>((resolve) => setTimeout(() => resolve(null), timedOut ? 0 : 1000));
    const [stdout, stderr] = (await Promise.race([streams, grace])) ?? ["", ""];
    return { cmd, code: timedOut ? null : code, stdout, stderr, ms: Date.now() - start, timedOut, error: null };
  } catch (e) {
    return notStarted(cmd, e instanceof Error ? e.message : String(e), Date.now() - start);
  }
}

export function runSync(cmd: string[]): CommandRun {
  const exe = Bun.which(cmd[0]!);
  if (!exe) return notStarted(cmd, "not found");
  const start = Date.now();
  try {
    const p = Bun.spawnSync([exe, ...cmd.slice(1)], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: DOCTOR_TIMEOUT_MS });
    const timedOut = p.exitedDueToTimeout === true;
    return { cmd, code: timedOut ? null : p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString(), ms: Date.now() - start, timedOut, error: null };
  } catch (e) {
    return notStarted(cmd, e instanceof Error ? e.message : String(e), Date.now() - start);
  }
}

/** What `output` says of a run: its first line (or JSON whole) when it exited with 0, else null. */
const outputOf = (run: CommandRun): string | null => (run.code === 0 && !run.timedOut && run.error === null ? firstOf(run.stdout, run.stderr) : null);

/** firstLine without blocking. */
export async function firstLineAsync(cmd: string[]): Promise<string | null> {
  return outputOf(await runAsync(cmd));
}

export function firstLine(cmd: string[]): string | null {
  return outputOf(runSync(cmd));
}

/** A command's answers, warmed in the background and read back without running it again. */
export function warmedOutput(): Pick<Probes, "output" | "run" | "warm"> {
  const cache = new Map<string, CommandRun>();
  const key = (cmd: string[]) => JSON.stringify(cmd);
  const run = (cmd: string[]) => {
    const k = key(cmd);
    if (!cache.has(k)) cache.set(k, runSync(cmd));
    return cache.get(k)!;
  };
  return {
    output: (cmd) => outputOf(run(cmd)),
    run,
    warm: async (cmds) => {
      await Promise.all(cmds.filter((c) => !cache.has(key(c))).map(async (c) => cache.set(key(c), await runAsync(c))));
    },
  };
}

/** The runner's GET /api/agents, or null when it doesn't answer in time. */
async function runnerAgents(url: string): Promise<AgentsResponse | null> {
  try {
    const res = await fetch(new URL("/api/agents", url), { signal: AbortSignal.timeout(25_000) });
    return res.ok ? ((await res.json()) as AgentsResponse) : null;
  } catch {
    return null;
  }
}

/** The machine's own answers. */
export function machineProbes(platform: Platform, env: Env = process.env): Probes {
  return {
    ...warmedOutput(),
    config: () => {
      try {
        return { ok: true, path: loadConfig(env).configPath };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
    runner: () => runnerUrl(env),
    runnerAgents,
    codex: codexBinary,
    claude: claudeBinary,
    shellInstalled: () => {
      try {
        return isInstalled(platform.shellPaths());
      } catch {
        return false;
      }
    },
    shellPid: () => {
      try {
        const file = pidFile(platform.settingsFile());
        if (!existsSync(file)) return null;
        const pid = Number(readFileSync(file, "utf8").trim());
        return Number.isSafeInteger(pid) && pid > 0 && platform.pidAlive(pid) ? pid : null;
      } catch {
        return null;
      }
    },
    login: async () => {
      if (platform.login === "xdg-autostart") return autostartOn(autostartFile(env));
      try {
        return (await login("status", undefined, platform)).openAtLogin;
      } catch {
        return null;
      }
    },
  };
}

export interface DoctorOptions {
  /** Print the checks as JSON (reportJson), for scripts. */
  json?: boolean;
}

/** The words after `doctor`: --json. Null when they are not that. */
export function parseDoctorArgs(words: string[]): DoctorOptions | null {
  if (words.some((w) => w !== "--json")) return null;
  return { json: words.includes("--json") };
}

/** Prints the report (a spinner while the checks run, on a terminal). Returns 1 when something needed is missing, else 0. */
export async function doctor(env: Env = process.env, log: Log = console.log, platform: Platform = currentPlatform(env), probes: Probes = machineProbes(platform, env), options: DoctorOptions = {}, ui: Ui = makeUi({ term: termOf(env) })): Promise<number> {
  const spinner = options.json ? null : ui.spin("checking");
  await probes.warm?.(allCommands(probes.codex(), claudeCommand(probes)));
  const list = await checks(platform, probes, env);
  spinner?.clear();
  if (options.json) log(reportJson(platform, list));
  else for (const line of report(platform, list, ui)) log(line);
  return list.some((c) => c.needed && !c.ok) ? 1 : 0;
}

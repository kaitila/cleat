// GET /api/agents: whether each agent can run here, as `cleat doctor` sees it (src/cli/doctor.ts):
// Claude Code installed (the Agent SDK's own binary, else `claude`: `--version`) and logged in (`auth status`), Codex installed
// (the binary the SDK runs, `--version`) and logged in (`codex login status`). The settings page
// shows it beside the agent choice. The commands are the doctor's; their answers are kept a while,
// as each one takes a moment and the page may ask often.
//
// A login is "in" or "out" only when the agent's own command said so; a check that could not be
// made (a timeout, a command that would not start or failed without an answer, a macOS keychain
// the process cannot reach) is "unknown", with its reason, logged, and not kept (D0073).
import type { AgentKind, AgentLogin, AgentStatus, AgentsResponse } from "../shared/protocol";
import { claudeBinary } from "./agent-claude";
import { codexBinary } from "./agent-codex";

/** What running a command did: its exit code (null when it never exited by itself), what it printed, and how long it took. */
export interface CommandRun {
  cmd: string[];
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  timedOut: boolean;
  /** Why it could not be started, or null. */
  error: string | null;
}

/** Runs a command with an argument array and says what happened. */
export type Run = (cmd: string[]) => Promise<CommandRun>;

/** How long an answer is kept: long enough for a page that reloads, short enough to see a login. */
export const STATUS_TTL_MS = 30_000;
export const TIMEOUT_MS = 10_000;
/** How long what a command printed is waited for once it has exited. */
const PIPE_GRACE_MS = 1000;

/** Runs a command, in `cwd` (the runner's own folder by default), killed after `timeout` ms. Never throws. */
export function runCommand(timeout = TIMEOUT_MS, cwd?: string): Run {
  return async (cmd) => {
    const start = Date.now();
    let timedOut = false;
    try {
      const proc = Bun.spawn(cmd, { ...(cwd ? { cwd } : {}), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const timer = setTimeout(() => {
        timedOut = true;
        proc.kill();
      }, timeout);
      const streams = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      const exited = await proc.exited;
      clearTimeout(timer);
      // A child of the command (`sh -c` running another program) can keep the pipes open after the
      // command itself has ended: what it printed is read for at most a moment more, none after a timeout.
      const grace = new Promise<null>((resolve) => setTimeout(() => resolve(null), timedOut ? 0 : PIPE_GRACE_MS));
      const [stdout, stderr] = (await Promise.race([streams, grace])) ?? ["", ""];
      return { cmd, code: timedOut ? null : exited, stdout, stderr, ms: Date.now() - start, timedOut, error: null };
    } catch (e) {
      return { cmd, code: null, stdout: "", stderr: "", ms: Date.now() - start, timedOut: false, error: e instanceof Error ? e.message : String(e) };
    }
  };
}

export const machineRun: Run = runCommand();

const firstLine = (text: string | null | undefined) => text?.trim().split("\n")[0]?.trim() || null;
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
/** The command's name and its words, without the binary's folder. */
const shortCmd = (cmd: string[]) => [cmd[0]!.split("/").pop(), ...cmd.slice(1)].join(" ");

/** Whether the command ran and exited with 0. */
export const succeeded = (run: CommandRun) => run.code === 0 && !run.timedOut && run.error === null;

/** Why a command gave no usable answer, in a few words: for the detail line and the log. */
export function failure(run: CommandRun): string {
  const name = shortCmd(run.cmd);
  if (run.error !== null) return `${name} could not start (${run.error})`;
  if (run.timedOut) return `${name} timed out after ${Math.round(run.ms / 1000)} s`;
  const said = (firstLine(run.stderr) ?? firstLine(run.stdout))?.replace(/\.$/, "");
  if (run.code !== 0) return `${name} exited with code ${run.code}${said ? `: ${said}` : ""}`;
  return `${name} gave an answer it doesn't usually give${said ? `: ${said}` : ""}`;
}

/** One line for the runner's log: the command, its exit code, how long, whether it timed out, and the start of stderr. */
export function logLine(run: CommandRun): string {
  const err = run.stderr.trim().split("\n").slice(0, 3).join(" | ");
  return `status check failed: ${run.cmd.join(" ")}: exit ${run.code ?? "none"}, ${run.ms} ms, timedOut ${run.timedOut}${run.error ? `, error ${run.error}` : ""}${err ? `, stderr: ${err}` : ""}`;
}

/** What a login command said. `detail` is how it said it, in our words ("signed in using ChatGPT"). */
export interface LoginAnswer {
  login: AgentLogin;
  detail: string;
  reason: string | null;
  /** What the login is on, in words ("Claude Max", "ChatGPT"), when the agent said it. */
  plan?: string;
}

const planOf = (said: unknown, prefix = ""): { plan?: string } => (typeof said === "string" && /^[a-z]+( [a-z]+)?$/i.test(said) ? { plan: `${prefix}${said.charAt(0).toUpperCase()}${said.slice(1)}` } : {});

const unknown = (run: CommandRun): LoginAnswer => ({ login: "unknown", detail: "couldn't check the sign-in", reason: failure(run) });

/**
 * `claude auth status`: JSON with `loggedIn`. It exits 1 when that is false, so the exit code alone
 * doesn't tell a logout from a failure: the JSON does.
 */
export function claudeLogin(run: CommandRun): LoginAnswer {
  if (run.error === null && !run.timedOut) {
    const text = run.stdout.trim();
    const json = text.startsWith("{") ? safeJson(text) : null;
    if (json && typeof json.loggedIn === "boolean") return json.loggedIn ? { login: "in", detail: "signed in", reason: null, ...planOf(json.subscriptionType, "Claude ") } : { login: "out", detail: "not signed in", reason: null };
  }
  return unknown(run);
}

/** `codex login status`: "Logged in using …" (exit 0) or "Not logged in" (exit 1), on stderr. */
export function codexLogin(run: CommandRun): LoginAnswer {
  if (run.error === null && !run.timedOut) {
    const said = firstLine(run.stdout) ?? firstLine(run.stderr);
    if (said && /^logged in/i.test(said) && run.code === 0) return { login: "in", detail: said.replace(/^logged in/i, "signed in"), reason: null, ...planOf(/ using (?:an? )?(ChatGPT|API key)/i.exec(said)?.[1]) };
    if (said && /^not logged in/i.test(said)) return { login: "out", detail: "not signed in", reason: null };
  }
  return unknown(run);
}

function safeJson(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The command that shows whether this process can reach the macOS keychain, where both agents keep their login. */
export const KEYCHAIN_PROBE = ["/usr/bin/security", "list-keychains"];

/**
 * On macOS, an "out" is believed only when this process can reach the keychain. A process left from
 * an earlier login session can't (every call fails with errSecParam), and then both agents say
 * "not logged in" exactly as after a real logout (D0073). Elsewhere, and for "in", the answer stands.
 */
export async function confirmOut(answer: LoginAnswer, run: Run, platform: NodeJS.Platform, logged: CommandRun[]): Promise<LoginAnswer> {
  if (!needsKeychain(answer, platform)) return answer;
  const probe = await run(KEYCHAIN_PROBE);
  if (!succeeded(probe)) logged.push(probe);
  return keychainVerdict(answer, probe);
}

/** Whether an answer is to be checked against the keychain: an "out" on macOS. */
export const needsKeychain = (answer: LoginAnswer, platform: NodeJS.Platform) => answer.login === "out" && platform === "darwin";

/** An "out" stands when the keychain probe succeeded; otherwise the login couldn't be checked. */
export function keychainVerdict(answer: LoginAnswer, probe: CommandRun): LoginAnswer {
  if (succeeded(probe)) return answer;
  return { login: "unknown", detail: "couldn't check the sign-in", reason: `the macOS keychain can't be reached from here (${failure(probe)}), as in a process left from an earlier login session` };
}

const FIX = { claude: "Press Sign in (or, in a terminal: cleat login).", codex: "Press Sign in (or, in a terminal: cleat login codex)." };
const RETRY = "Try: cleat restart";
const NOT_INSTALLED = { claude: "cleat update installs it again with the app, then press Sign in.", codex: "cleat update installs it again with the app, then press Sign in." };

/** The status for an installed agent from its version and login answer. */
function statusOf(agent: AgentKind, version: string, answer: LoginAnswer): AgentStatus {
  const base = { agent, installed: true, version, loggedIn: answer.login === "in", login: answer.login, reason: answer.reason };
  if (answer.login === "in") return { ...base, detail: `${version}, ${answer.detail}`, fix: "", ...(answer.plan ? { plan: answer.plan } : {}) };
  if (answer.login === "out") return { ...base, detail: `${version}, not signed in`, fix: FIX[agent] };
  return { ...base, detail: `${version}, couldn't check the sign-in: ${answer.reason}`, fix: RETRY };
}

/** The status when `--version` gave no version: not installed, or (timed out) not known. */
function versionless(agent: AgentKind, run: CommandRun | null): AgentStatus {
  if (run && run.timedOut) {
    const reason = failure(run);
    return { agent, installed: true, version: null, loggedIn: false, login: "unknown", reason, detail: `couldn't check: ${reason}`, fix: RETRY };
  }
  return { agent, installed: false, version: null, loggedIn: false, login: "out", reason: null, detail: "Not installed", fix: NOT_INSTALLED[agent] };
}

export interface CheckOptions {
  run: Run;
  platform?: NodeJS.Platform;
  /** The runs that failed, for the log. */
  failed?: CommandRun[];
}

/** Claude Code's status: the doctor's "Claude Code" and "Claude Code login" checks. */
export async function claudeStatus(o: CheckOptions, binary: string | null = null): Promise<AgentStatus> {
  const failed = o.failed ?? [];
  const cmd = binary ?? "claude";
  const v = await o.run([cmd, "--version"]);
  const version = succeeded(v) ? firstLine(v.stdout) ?? firstLine(v.stderr) : null;
  if (version === null) {
    if (v.timedOut) failed.push(v);
    return versionless("claude", v);
  }
  const s = await o.run([cmd, "auth", "status"]);
  let answer = claudeLogin(s);
  if (answer.login === "unknown") failed.push(s);
  answer = await confirmOut(answer, o.run, o.platform ?? process.platform, failed);
  return statusOf("claude", version, answer);
}

/** Codex's status: the doctor's "Codex" and "Codex login" checks. */
export async function codexStatus(o: CheckOptions, binary: string | null): Promise<AgentStatus> {
  const failed = o.failed ?? [];
  if (binary === null) return versionless("codex", null);
  const v = await o.run([binary, "--version"]);
  const version = succeeded(v) ? firstLine(v.stdout) ?? firstLine(v.stderr) : null;
  if (version === null) {
    if (v.timedOut) failed.push(v);
    return versionless("codex", v);
  }
  const s = await o.run([binary, "login", "status"]);
  let answer = codexLogin(s);
  if (answer.login === "unknown") failed.push(s);
  answer = await confirmOut(answer, o.run, o.platform ?? process.platform, failed);
  return statusOf("codex", version, answer);
}

/** What the route answers with: a function the server calls for each GET. `fresh`: ask again now (after a sign-in, D0077). */
export type AgentStatusSource = (fresh?: boolean) => Promise<AgentsResponse>;

export interface MachineStatusOptions {
  run?: Run;
  codex?: () => string | null;
  claude?: () => string | null;
  now?: () => number;
  platform?: NodeJS.Platform;
  log?: (line: string) => void;
}

/**
 * The machine's status, asked at most once per STATUS_TTL_MS (and once at a time). An answer with
 * an agent whose login couldn't be checked is not kept: the next request asks again. Each failed
 * command goes to the log.
 */
export function machineStatus(options: MachineStatusOptions = {}): AgentStatusSource {
  const { run = machineRun, codex = codexBinary, claude = claudeBinary, now = Date.now, platform = process.platform, log = (line) => console.error(line) } = options;
  let kept: { at: number; answer: Promise<AgentsResponse> } | null = null;
  return (fresh = false) => {
    const t = now();
    if (kept === null || fresh || t - kept.at >= STATUS_TTL_MS) {
      const failed: CommandRun[] = [];
      const o = { run, platform, failed };
      const answer = Promise.all([claudeStatus(o, claude()), codexStatus(o, codex())]).then((agents) => {
        for (const f of failed) log(logLine(f));
        // Not kept: once this answer is out, the next request checks again.
        if (agents.some((a) => a.login === "unknown") && kept?.answer === answer) kept = null;
        return { agents, checkedAt: new Date(t).toISOString() };
      });
      kept = { at: t, answer };
    }
    return kept.answer;
  };
}

/** With the fake agent (tests, CI) no command runs: both agents are there and logged in. */
export function fakeStatus(): AgentStatusSource {
  const one = (agent: AgentKind): AgentStatus => ({ agent, installed: true, version: "fake", loggedIn: true, login: "in", reason: null, detail: "The fake agent stands in", fix: "" });
  return async () => ({ agents: [one("claude"), one("codex")], checkedAt: new Date().toISOString() });
}

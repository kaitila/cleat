#!/usr/bin/env bun
// The install line for real, on a machine that is thrown away after: .github/workflows/install.yml runs it on GitHub's
// Mac and Ubuntu, from nothing (FROM=nothing) and from the version main has (FROM=main). It installs into the real home,
// takes port 4777 and uses sudo, so it refuses to run anywhere else.
// The line is site/install.sh of this commit ($DRIVER/new.sh) with one line changed: the commit it fetches ($SHA).
// What was on the terminal (.txt, .cast) and on the screen (.png) goes to $OUT. Exit 1 when a check failed.
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { render } from "./screen";

if (process.env.GITHUB_ACTIONS !== "true") {
  console.error("install-check installs Cleat into this machine's real home: it runs on GitHub's runners only (.github/workflows/install.yml)");
  process.exit(2);
}
const need = (name: string) => process.env[name] || (console.error(`${name} is not set`), process.exit(2));
const [FROM, SHA, OUT, DRIVER] = [need("FROM"), need("SHA"), need("OUT"), need("DRIVER")];
const PASSWORD = process.env.PASSWORD ?? "";
if (!/^[0-9a-f]{40}$/.test(SHA)) throw new Error(`SHA is not a commit: ${SHA}`);

const MAC = process.platform === "darwin";
const HOME = homedir();
const URL_ = "http://127.0.0.1:4777";
const CONFIG = join(HOME, ".config", "cleat");
const DATA = join(HOME, ".local", "share", "cleat");
const SHELL_HOME = MAC ? join(HOME, "Library", "Application Support", "cleat") : DATA;
const SHELL_APP = join(SHELL_HOME, "shell");
const SHELL_DATA = MAC ? join(HOME, "Library", "Application Support", "cleat-shell") : join(HOME, ".config", "cleat-shell");
const SANDBOX = join(SHELL_APP, "node_modules", "electron", "dist", "chrome-sandbox");
const AUTOSTART = join(HOME, ".config", "autostart", "cleat.desktop");
const PACKAGE = join(HOME, ".bun", "install", "global", "node_modules", "cleat");
const PROFILES = [".zshrc", ".zprofile", ".bashrc", ".bash_profile", ".profile"].map((f) => join(HOME, f));
const profilesBefore = PROFILES.map((f) => (existsSync(f) ? readFileSync(f, "utf8") : null));

/** A new person's environment: no CI, no bun, no node. */
const ENV: Record<string, string> = {
  HOME,
  USER: userInfo().username,
  LOGNAME: userInfo().username,
  SHELL: MAC ? "/bin/zsh" : "/bin/bash",
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  TERM: "xterm-256color",
  COLORTERM: "truecolor",
  LANG: MAC ? "en_US.UTF-8" : "C.UTF-8",
};
for (const name of ["TMPDIR", "DISPLAY", "DBUS_SESSION_BUS_ADDRESS"]) if (process.env[name]) ENV[name] = process.env[name]!;

const failures: string[] = [];
function check(ok: boolean, what: string, more = ""): boolean {
  console.log(`${ok ? "ok    " : "FAILED"} ${what}${!ok && more ? `: ${more}` : ""}`);
  if (!ok) failures.push(what);
  return ok;
}
const title = (text: string) => console.log(`\n== ${text}`);

async function until(what: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(250)) if (await what()) return true;
  return false;
}

function sh(cmd: string[], input = "", env = ENV): { code: number; out: string } {
  const p = Bun.spawnSync(cmd, { env, stdin: Buffer.from(input), stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
}
/** As root, for what a person would do by hand, and for looking at processes that don't let others look. */
const sudo = (...cmd: string[]) => sh(["sudo", "-S", "-p", "", ...cmd], `${PASSWORD}\n`);
/** A command in a new terminal's login shell: what "in a new terminal" means. */
const newTerminal = (command: string) => sh([ENV.SHELL!, "-lic", command]);

/** The copy of an install.sh that fetches `sha`. The line it replaces has to be there once, as it is. */
function line(file: string, sha: string | null): string {
  const path = join(DRIVER, `run-${file}`);
  const text = readFileSync(join(DRIVER, file), "utf8");
  if (sha === null) return writeFileSync(path, text), path;
  const asks = /^ {2}sha="\$\(curl .*\/commits\/HEAD .*\)"$/gm;
  if (text.match(asks)?.length !== 1) throw new Error(`${file} no longer asks for the newest commit on one line`);
  writeFileSync(path, text.replace(asks, `  sha="${sha}"`));
  return path;
}

interface Ran { code: number; seconds: number; screen: string; raw: string }
let shots = 0;

/** A command in a pseudo-terminal, as a person has it. `act` types. */
async function terminal(name: string, cols: number, command: string[], act?: (t: Typing) => Promise<void>): Promise<Ran> {
  let raw = "";
  const started = Date.now();
  const cast: string[] = [JSON.stringify({ version: 2, width: cols, height: 40 })];
  const decoder = new TextDecoder();
  const p = Bun.spawn(command, {
    env: ENV,
    cwd: HOME,
    terminal: {
      cols,
      rows: 40,
      name: "xterm-256color",
      data: (_t, chunk) => {
        const text = decoder.decode(chunk, { stream: true });
        raw += text;
        cast.push(JSON.stringify([(Date.now() - started) / 1000, "o", text]));
      },
    },
  });
  let over = false;
  void p.exited.then(() => (over = true));
  const typing: Typing = {
    sees: (what, ms = 240_000) => until(() => over || what.test(raw), ms).then(() => what.test(raw)),
    type: (text) => void p.terminal!.write(text),
  };
  const kill = setTimeout(() => p.kill("SIGKILL"), 420_000);
  await act?.(typing);
  const code = await p.exited;
  clearTimeout(kill);
  await Bun.sleep(200);
  p.terminal!.close();
  const broken: string[] = [];
  const screen = render(raw, cols, (l) => broken.push(l));
  const seconds = Math.round((Date.now() - started) / 1000);
  writeFileSync(join(OUT, `${name}.txt`), screen);
  writeFileSync(join(OUT, `${name}.cast`), `${cast.join("\n")}\n`);
  console.log(`-- ${name}: exit ${code}, ${seconds} s, ${cols} columns\n${screen.replace(/^/gm, "  | ")}`);
  // The command to copy stays one line, whatever the width: broken by us it couldn't be pasted.
  const cut = broken.filter((l) => !l.startsWith('sudo chown root "$HOME/'));
  check(cut.length === 0, `${name}: every line fits ${cols} columns`, JSON.stringify(cut[0]));
  return { code, seconds, screen, raw };
}
interface Typing { sees(what: RegExp, ms?: number): Promise<boolean>; type(text: string): void }

const QUESTION = /Allow that one file\?/;
/** Answers the sandbox's question, and sudo's when the answer is yes. */
const answer = (yes: boolean) => async (t: Typing) => {
  if (MAC || !(await t.sees(QUESTION))) return;
  await Bun.sleep(300);
  t.type(yes ? "\r" : "n\r");
  if (yes && (await t.sees(/\[sudo[^\n]*assword[^\n]*:/i, 20_000))) t.type(`${PASSWORD}\r`);
};
const install = (name: string, cols: number, act?: (t: Typing) => Promise<void>, file = line("new.sh", SHA)) => terminal(name, cols, ["/bin/sh", "-c", `cat '${file}' | sh`], act);

interface Proc { pid: number; command: string }
/** Cleat's own processes: the runner, and the app (Electron's main process only). */
function processes(): { runners: Proc[]; apps: Proc[]; all: Proc[] } {
  const all = sh(["ps", "-axww", "-o", "pid=,command="]).out.split("\n").map((l) => /^\s*(\d+) (.*)$/.exec(l)).filter((m) => m !== null).map((m) => ({ pid: Number(m[1]), command: m[2]! }));
  const ours = all.filter((p) => p.command.includes(SHELL_APP) || p.command.includes("runner/main.ts"));
  return {
    runners: ours.filter((p) => p.command.includes("runner/main.ts")),
    apps: ours.filter((p) => /\/(electron|Electron)( |$)/.test(p.command) && !p.command.includes("--type=") && !p.command.includes("crashpad")),
    all: ours,
  };
}
const pids = (list: Proc[]) => list.map((p) => p.pid).join(" ");

async function get<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(URL_ + path, { signal: AbortSignal.timeout(10_000) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/** How many colours the middle of the notch's panel has, on Ubuntu's 1440 wide screen: one is a window nobody painted. */
const colours = () => Number(/\d+/.exec(sh(["import", "-window", "root", "-crop", "400x200+520+10", "+repage", "-format", "%k", "info:"]).out)?.[0] ?? 0);

/** A picture of the screen. `shows`: the app's panel is open on it, and has to be drawn. */
async function picture(name: string, shows = true): Promise<void> {
  if (!MAC && shows) {
    const from = Date.now();
    const drawn = await until(() => colours() > 1, 30_000);
    check(drawn, `${name}: the app's panel is drawn`, "one colour for 30 s");
    console.log(`       after ${Date.now() - from} ms`);
  }
  await Bun.sleep(4000);
  if (!MAC && shows) check(colours() > 1, `${name}: and stays drawn`);
  const file = join(OUT, `${++shots}-${name}.png`);
  const p = MAC ? sh(["/usr/sbin/screencapture", "-x", file]) : sh(["import", "-window", "root", file]);
  check(p.code === 0 && existsSync(file), `a picture of the screen: ${name}`, p.out.trim());
  if (!MAC) console.log(sh(["xwininfo", "-root", "-tree"]).out.split("\n").filter((l) => /cleat|electron/i.test(l)).join("\n"));
}

/** What the last lines say is true: the runner answers, the app runs, and a new terminal has the command. */
async function ready(name: string): Promise<void> {
  const health = await get<{ ok: boolean; build: string }>("/health");
  check(health?.ok === true, `${name}: the runner answers on 4777`);
  const up = await until(async () => (await get<{ shell: { connected: boolean } }>("/api/platform"))?.shell.connected === true, 20_000);
  check(up, `${name}: the app is connected to it`);
  const now = processes();
  check(now.runners.length === 1 && now.apps.length === 1, `${name}: one runner and one app run`, now.all.map((p) => `${p.pid} ${p.command.slice(0, 160)}`).join("\n"));
  const found = newTerminal("command -v cleat && cleat status");
  check(found.code === 0, `${name}: cleat is found in a new terminal`, found.out);
  if (!MAC) sandboxed(name);
}

/** The app's pages are in Chromium's sandbox: their own pid namespace and a seccomp filter, and nobody turned it off. */
function sandboxed(name: string): void {
  const all = processes().all;
  check(!all.some((p) => p.command.includes("--no-sandbox")), `${name}: no --no-sandbox`);
  const page = all.find((p) => p.command.includes("--type=renderer"));
  if (!check(page !== undefined, `${name}: the app has a page`)) return;
  const space = sudo("readlink", `/proc/${page!.pid}/ns/pid`).out.trim();
  const seccomp = /^Seccomp:\s+(\d)/m.exec(sudo("cat", `/proc/${page!.pid}/status`).out)?.[1];
  check(/^pid:/.test(space) && space !== readlinkSync("/proc/self/ns/pid") && seccomp === "2", `${name}: its pages are in the sandbox`, `${space}, seccomp ${seccomp}`);
}
const allowed = () => existsSync(SANDBOX) && statSync(SANDBOX).uid === 0 && (statSync(SANDBOX).mode & 0o7777) === 0o4755;

async function firstRun(name: string, due: boolean): Promise<void> {
  const welcome = await get<{ firstRun: boolean }>("/api/welcome");
  check(welcome?.firstRun === due, `${name}: the first run is ${due ? "due" : "over"}`, JSON.stringify(welcome));
}

/** Stops Cleat by its own commands; a process they leave is a failure. */
async function stopped(name: string): Promise<void> {
  const gone = await until(() => processes().all.length === 0, 10_000);
  check(gone, `${name}: nothing of Cleat's runs`, processes().all.map((p) => `${p.pid} ${p.command.slice(0, 160)}`).join("\n"));
}

/** Back to a machine that never had Cleat or bun. */
async function wipe(): Promise<void> {
  if (existsSync(join(PACKAGE, "src", "cli.ts"))) newTerminal("cleat uninstall");
  for (const p of processes().all) try { process.kill(p.pid, "SIGKILL"); } catch { /* gone already */ }
  await until(() => processes().all.length === 0, 5000);
  for (const path of [join(HOME, ".bun"), CONFIG, DATA, SHELL_HOME, SHELL_DATA, AUTOSTART]) rmSync(path, { recursive: true, force: true });
  PROFILES.forEach((f, i) => (profilesBefore[i] === null ? rmSync(f, { force: true }) : writeFileSync(f, profilesBefore[i]!)));
}

// ---------- From nothing ----------

async function fromNothing(): Promise<void> {
  title("The line, from nothing, at 80 columns");
  check(Bun.which("bun", { PATH: ENV.PATH! }) === null && !existsSync(join(HOME, ".bun", "bin")), "there is no bun to begin with");
  check(Bun.which("node", { PATH: ENV.PATH! }) === null, "nor node");
  let asked = false;
  const first = await install("first", 80, async (t) => {
    await answer(true)(t);
    asked = !MAC;
  });
  check(first.code === 0, "it exits 0", String(first.code));
  check(/Cleat is ready/.test(first.screen), "it says Cleat is ready");
  check(QUESTION.test(first.raw) === !MAC, MAC ? "it asks nothing" : "it asks for the sandbox only");
  check((first.screen.match(/\?/g) ?? []).length === (asked ? 1 : 0), "no other question");
  if (!MAC) check(allowed(), "chrome-sandbox is root's, with 4755");
  await ready("first");
  await firstRun("first", true);
  await picture("first-run");

  title("The line again, at 120 columns");
  const before = processes();
  const again = await install("again", 120);
  check(again.code === 0, "it exits 0", String(again.code));
  check(!QUESTION.test(again.raw), "it asks nothing the second time");
  await ready("again");
  check(pids(before.runners) === pids(processes().runners), "the same runner runs on");
  await picture("again");

  title("cleat doctor, then cleat uninstall");
  const doctor = await terminal("doctor", 80, [ENV.SHELL!, "-lic", "cleat doctor"]);
  check(doctor.code === 0, "doctor finds nothing broken", String(doctor.code));
  const uninstall = await terminal("uninstall", 80, [ENV.SHELL!, "-lic", "cleat uninstall"]);
  check(uninstall.code === 0, "uninstall exits 0", String(uninstall.code));
  await stopped("uninstall");
  check(!existsSync(SHELL_APP), "the app's folder is gone");
  check(existsSync(DATA), "the sessions are kept, as it says");
  check(!existsSync(AUTOSTART), "it no longer starts at login");
  check(newTerminal("command -v cleat").code !== 0, "the cleat command is gone");
  const last = /bun remove --global \S+/.exec(uninstall.screen)?.[0];
  if (check(last !== undefined, "it says how to remove the rest")) {
    check(newTerminal(last!).code === 0 && !existsSync(PACKAGE), "and that removes it");
  }

  title("Ctrl+C while Cleat downloads, then the line again");
  await wipe();
  const cut = await install("ctrl-c", 80, async (t) => {
    await t.sees(/Getting Cleat/);
    await Bun.sleep(1500);
    t.type("\x03");
  });
  check(cut.code === 130 && /Stopped\. Run the install line again/.test(cut.screen), "it stops, says so, exit 130", String(cut.code));
  await stopped("ctrl-c");
  const on = await install("after-ctrl-c", 120, answer(false));
  if (MAC) {
    check(on.code === 0, "the line goes on from there", String(on.code));
    await ready("after-ctrl-c");
  } else {
    title("That time with no as the answer");
    check(!allowed(), "chrome-sandbox is left alone");
    check(processes().apps.length === 0, "the app was not started");
    await picture("answered-no", false);
    const quit = await install("ctrl-c-at-question", 80, async (t) => {
      if (await t.sees(QUESTION)) await Bun.sleep(300);
      t.type("\x03");
    });
    check(quit.code === 130 && /Stopped\. Run the install line again/.test(quit.screen), "Ctrl+C at the question stops, exit 130", String(quit.code));
    const asksAgain = await install("after-no", 80, answer(true));
    check(QUESTION.test(asksAgain.raw) && asksAgain.code === 0, "the next run asks again, and goes on", String(asksAgain.code));
    check(allowed(), "chrome-sandbox is root's, with 4755");
    await ready("after-no");
  }

  title("Port 4777 taken by something else");
  newTerminal("cleat shell stop; cleat stop");
  await stopped("stop");
  const other = Bun.serve({ hostname: "127.0.0.1", port: 4777, fetch: () => new Response("something else", { status: 404 }) });
  const taken = await install("port-taken", 80);
  check(taken.code === 1 && /port 4777/.test(taken.screen), "it says which port, and exits 1", String(taken.code));
  check(processes().runners.length === 0, "no runner is left behind");
  await other.stop(true);
  const free = await install("port-free", 80);
  check(free.code === 0, "with the port free the line goes on", String(free.code));
  await ready("port-free");

  title("Into a pipe, with no terminal, from nothing");
  await wipe();
  for (const [name, asks] of [["pipe", !MAC], ["pipe-again", false]] as const) {
    const started = Date.now();
    const p = Bun.spawn(["/bin/sh", "-c", `cat '${line("new.sh", SHA)}' | sh`], { env: ENV, cwd: HOME, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    writeFileSync(join(OUT, `${name}.txt`), `${out}\n--- stderr\n${err}`);
    console.log(`-- ${name}: exit ${code}, ${Math.round((Date.now() - started) / 1000)} s\n${out}${err && `--- stderr\n${err}`}`);
    check(!/[\x1b\r\x07]/.test(out + err), `${name}: plain lines`);
    check(code === (asks ? 1 : 0), `${name}: exit ${asks ? "1, as the app can't start without the answer" : "0"}`, String(code));
    if (asks) {
      check(processes().apps.length === 0, `${name}: no app was started without its sandbox`);
      sudo("chown", "root", SANDBOX);
      sudo("chmod", "4755", SANDBOX);
    } else await ready(name);
    if (MAC) break;
  }
}

// ---------- From the version main has ----------

const SESSION = "11111111-2222-4333-8444-555555555555";
const WORK = join(HOME, "work", "site");
const SETTINGS = {
  theme: "dark",
  workspaces: [{ name: "site", path: WORK }],
  shell: { hotkey: "Control+Alt+K", snipHotkey: "Control+Alt+S", chatHotkey: "Control+Alt+J", dock: true, startOnLogin: true },
  plugins: { gone: { enabled: false, options: { key: "kept" } } },
};

/** main's version, installed by its own install.sh and running, with a config, keys and a session of a person's. */
async function oldVersion(name: string, sandbox: boolean): Promise<{ build: string; pids: number[]; kept: Map<string, string> }> {
  await wipe();
  const old = await install(name, 120, undefined, line("main.sh", null));
  console.log(`main's own line exits ${old.code}`);
  // main's own line leaves bun's folder off the person's PATH: they have to name it.
  const withBun = (command: string) => newTerminal(`PATH="$HOME/.bun/bin:$PATH"; ${command}`).out;
  console.log(withBun("cleat shell stop; cleat stop"));
  mkdirSync(WORK, { recursive: true });
  mkdirSync(CONFIG, { recursive: true });
  mkdirSync(join(DATA, "events"), { recursive: true });
  const at = "2026-01-02T03:04:05.000Z";
  writeFileSync(join(CONFIG, "config.json"), JSON.stringify(SETTINGS, null, 2));
  chmodSync(join(CONFIG, "config.json"), 0o600);
  const kept = new Map([
    [join(DATA, "google-accounts.json"), JSON.stringify({ kept: "as it was" })],
    [join(DATA, "events", `${SESSION}.jsonl`), `${JSON.stringify({ seq: 1, ts: at, kind: "user", text: "Fix the footer" })}\n`],
  ]);
  for (const [file, text] of kept) writeFileSync(file, text, { mode: 0o600 });
  writeFileSync(join(DATA, "sessions.json"), JSON.stringify([{ id: SESSION, claudeSessionId: null, workspace: "site", cwd: WORK, title: "Fix the footer", source: "cleat", status: "idle", createdAt: at, updatedAt: at, lastSeq: 1 }]));
  if (sandbox && !MAC) {
    // What Electron's own message tells a person to do, when main's version doesn't start here.
    sudo("chown", "root", SANDBOX);
    sudo("chmod", "4755", SANDBOX);
  }
  console.log(withBun("cleat start; cleat shell start"));
  const health = await get<{ build: string }>("/health");
  check(health !== null, `${name}: main's runner answers`);
  if (MAC || sandbox) check(await until(() => processes().apps.length === 1, 15_000), `${name}: main's app runs`);
  const sessions = await get<{ sessions: { id: string }[] }>("/api/sessions");
  check(sessions?.sessions.some((s) => s.id === SESSION) === true, `${name}: main's runner has the session`, JSON.stringify(sessions));
  // This person has been through main's first run.
  await fetch(`${URL_}/api/welcome/done`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  await firstRun(name, false);
  await picture(name, sandbox);
  return { build: health?.build ?? "", pids: processes().all.map((p) => p.pid), kept };
}

async function upgraded(name: string, old: Awaited<ReturnType<typeof oldVersion>>): Promise<void> {
  await ready(name);
  const health = await get<{ build: string }>("/health");
  check(health !== null && health.build !== old.build, `${name}: the runner is the new one`, `${health?.build}`);
  check(readFileSync(join(HOME, ".bun", "install", "global", "bun.lock"), "utf8").includes(SHA.slice(0, 7)), `${name}: the package is this commit`);
  const left = processes().all.filter((p) => old.pids.includes(p.pid));
  check(left.length === 0, `${name}: no old process is left`, left.map((p) => `${p.pid} ${p.command.slice(0, 160)}`).join("\n"));
  const config = join(CONFIG, "config.json");
  const now = JSON.parse(readFileSync(config, "utf8")) as Record<string, unknown>;
  for (const [key, value] of Object.entries(SETTINGS)) check(Bun.deepEquals(now[key], value), `${name}: the config's ${key} is as it was`, JSON.stringify(now[key]));
  check((statSync(config).mode & 0o777) === 0o600, `${name}: the config is as private as it was`);
  for (const [file, text] of old.kept) check(existsSync(file) && readFileSync(file, "utf8") === text, `${name}: ${file.replace(HOME, "~")} is as it was`);
  const sessions = await get<{ sessions: { id: string; title: string }[] }>("/api/sessions");
  check(sessions?.sessions.some((s) => s.id === SESSION && s.title === "Fix the footer") === true, `${name}: the session is there`, JSON.stringify(sessions));
  const spaces = await get<{ workspaces: { name: string }[] }>("/api/workspaces");
  check(spaces?.workspaces.some((w) => w.name === "site") === true, `${name}: the workspace is there`, JSON.stringify(spaces));
  await firstRun(name, false);
  await picture(name);
}

/** main's line left the cleat command off the PATH: the new one says which line to add to the profile. The person does. */
function asTold(ran: Ran): void {
  const told = /add this to\s+~\/(\S+):\s+(export PATH=.*)$/m.exec(ran.screen);
  if (check(told !== null, "it says how to get the cleat command")) appendFileSync(join(HOME, told![1]!), `\n${told![2]}\n`);
}

async function fromMain(): Promise<void> {
  title("main's version, then the new line");
  const one = await oldVersion("main-1", false);
  const up = await install("upgrade-line", 80, answer(true));
  check(up.code === 0, "it exits 0", String(up.code));
  asTold(up);
  await upgraded("upgrade-line", one);

  if (!MAC) { // TEMPORARY: how long is the panel up and not painted, from a cold disk?
    for (let i = 1; i <= 12; i++) {
      newTerminal("cleat shell stop");
      await stopped(`cold ${i}`);
      sudo("sysctl", "-w", "vm.drop_caches=3");
      const from = Date.now();
      const start = Bun.spawn([ENV.SHELL!, "-lic", "cleat shell start"], { env: ENV, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      let up = 0;
      let drawn = 0;
      while (!drawn && Date.now() - from < 45_000) {
        const pixel = sh(["import", "-window", "root", "-crop", "1x1+720+200", "+repage", "-format", "%[hex:p{0,0}]", "info:"]).out.trim();
        if (!up && /F6F5F4/i.test(pixel)) up = Date.now() - from;
        if (colours() > 1) drawn = Date.now() - from;
        await Bun.sleep(50);
      }
      await start.exited;
      console.log(`cold ${i}: blank window at ${up} ms, drawn at ${drawn} ms`);
    }
  }

  title("main's version, then cleat update");
  const two = await oldVersion("main-2", true);
  // `cleat update` fetches main's newest commit; here that is the one being checked.
  appendFileSync(join(HOME, MAC ? ".zshrc" : ".bashrc"), '\nexport PATH="$HOME/.bun/bin:$PATH"\n');
  const file = join(PACKAGE, "src", "cli", "update.ts");
  const text = readFileSync(file, "utf8");
  const asks = "return (await latestFromApi()) ?? (await latestFromGit());";
  if (text.split(asks).length !== 2) throw new Error("main's update.ts no longer asks for the newest commit on one line");
  if (lstatSync(file).nlink > 1) rmSync(file); // bun hard-links its cache: the copy there stays as it was
  writeFileSync(file, text.replace(asks, `return "${SHA}";`));
  const update = await terminal("upgrade-update", 80, [ENV.SHELL!, "-lic", "cleat update"], answer(true));
  check(update.code === 0, "it exits 0", String(update.code));
  await upgraded("upgrade-update", two);
}

mkdirSync(OUT, { recursive: true });
console.log(`${process.platform} ${process.arch}, from ${FROM}, ${SHA}`);
if (!MAC) console.log(readFileSync("/etc/os-release", "utf8").split("\n")[0], "restrict_unprivileged_userns:", readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").trim());
else console.log(sh(["sw_vers"]).out);
try {
  await (FROM === "main" ? fromMain() : fromNothing());
} catch (e) {
  check(false, "the check ran to its end", e instanceof Error ? (e.stack ?? e.message) : String(e));
}
console.log(failures.length === 0 ? "\nAll ok." : `\n${failures.length} failed:\n  ${failures.join("\n  ")}`);
process.exit(failures.length === 0 ? 0 : 1);

#!/usr/bin/env bun
// The app's own commands: `cleat <command>` once `bun src/cli.ts link` has put it on the PATH, or `bun src/cli.ts <command>`.
// Every command prints through src/cli/ui.ts: the same marks, colours and spinners, and plain lines without a terminal.
import { homedir } from "node:os";
import { join } from "node:path";
import { addWorkspace } from "./cli/add";
import { pick } from "./cli/command";
import { link, linkCommand, unlink } from "./cli/link";
import { loginPlugin, newPlugin, openUrl } from "./cli/plugin";
import { resume } from "./cli/resume";
import * as runner from "./cli/runner";
import { parseLogin } from "../shell/src/login";
import { doctor, machineProbes, parseDoctorArgs } from "./cli/doctor";
import { clackAsk, commandNote, DEFAULTS, firstRun, parseSetupArgs, setup } from "./cli/setup";
import { parseUninstallArgs, uninstall } from "./cli/uninstall";
import { installCurrentShell } from "./cli/up";
import { agentLogin, APP, installKind, packageName, parseLoginAgent, parseUpdateArgs, update } from "./cli/update";
import { CleatError, detailsOf, explain, failureLines, plainError, type ErrorCode, type Failure } from "./cli/errors";
import { errorText, makeUi, promptOutput, stripAnsi, termOf, type Spinner, type State, type Ui } from "./cli/ui";
import { dataDirOf, onConfigWarning } from "./runner/config";
import { followRunner, install, isInstalled, login, pidFile, removeShell, startAndWait, stop, stopAndWait, writeRunnerLocation } from "./shell/install";
import { currentPlatform } from "./shell/platform";
import { allowSandbox } from "./shell/sandbox";
import { adoptLegacyEnv } from "./shared/legacy";

// The environment variables' names from before the renames, for one release (D0043, D0048, shared/legacy.ts). Before anything reads the environment.
adoptLegacyEnv();

const term = termOf();
const ui = makeUi({ term });
const { c } = ui;

/** The help, grouped and aligned like gh's: headings, then a command and what it does on each line. */
function usage(): string {
  const h = (s: string) => c.bold(s);
  const rows = (list: [string, string][]) => list.map(([name, what]) => `  ${name.padEnd(32)}${what}`).join("\n");
  return `Cleat: fire tasks at Claude Code from a hotkey, a pop-up and a chat.

${h("USAGE")}
  cleat <command> [flags]
  cleat                       up, or setup while there is no config yet

${h("GET STARTED")}
${rows([
  ["setup", "from a fresh install to a running app"],
  ["up", "start the runner, install and start the shell"],
  ["login [claude|codex]", "sign the agent in, its own way"],
  ["doctor [--json]", "check what it needs, with a fix for each"],
  ["update", "get the newest version, then up"],
])}

${h("WORKSPACES")}  the folders tasks run in
${rows([
  ["add [[name=]<folder>]", "add a workspace (default: this folder)"],
])}

${h("RUNNER")}
${rows([
  ["start [--login-env]", "start the runner in the background"],
  ["restart [--force]", "stop and start it (--force: cut off sessions)"],
  ["stop", "stop the runner"],
  ["status", "say whether the runner runs (exit 1 when not)"],
  ["logs", "print the end of the runner's log"],
  ["resume [id]", "continue a session here (no id: the newest)"],
])}

${h("SHELL")}  the tray app
${rows([
  ["shell install", "install the shell and Electron in its folder"],
  ["shell start", "start it: tray icon, keys and dock"],
  ["shell stop", "quit the shell"],
  ["shell login on|off|status", "start the shell when you log in"],
  ["shell selftest", "install it and run its self-test"],
])}

${h("PLUGINS")}  tabs in the dock (docs/plugins.md)
${rows([
  ["plugin new <name>", "write a plugin to start from"],
  ["plugin login <name>", "sign a plugin in"],
])}

${h("MORE")}
${rows([
  ["link [dir]", "put cleat on the PATH (default: bun's)"],
  ["unlink [dir]", "remove that link"],
  ["uninstall [--purge]", "undo setup (--purge: config and sessions too)"],
  ["help", "print this"],
])}

${h("SETUP FLAGS")}  without a terminal: --yes, or all of these
${rows([
  ["-y, --yes", "take every default without asking"],
  ["--workspace [name=]<folder>", "a workspace, repeatable; the first is default"],
  ["--hotkey <keys>", "keys for a new task, such as Control+Alt+Space"],
  ["--snip-hotkey <keys>", "the keys for the snip"],
  ["--plugins <names>", "built-in plugins to turn on"],
  ["--chat-hotkey <keys>", "the keys for the chat (optional)"],
  ["--permission-mode auto|default", "default asks for everything"],
  ["--no-login", "start at login off (else on)"],
  ["--link-dir <folder>", "where the command's link goes"],
])}

${h("EXAMPLES")}
  $ cleat setup
  $ cleat setup --yes --workspace web=~/code/web --no-login
  $ cleat doctor --json
  $ cd ~/code/web && cleat add

${h("LEARN MORE")}
  README.md and docs/platforms.md. Colour follows NO_COLOR and FORCE_COLOR.`;
}

function usageError(why?: string): never {
  if (why) console.error(`${ui.mark("fail")} ${why}\n`);
  console.error(usage());
  process.exit(2);
}

type Log = (line: string) => void;

/** What Ctrl+C in setup says: the install script's words (site/install.sh) when that is what runs. */
const STOPPED = { line: "Stopped. Run the install line again to go on from here.", setup: "Stopped. Run cleat setup again to go on from here." };

/** What the config warned about, kept until no spinner has the line: then said once, as a line of the list. */
const notes: string[] = [];
onConfigWarning((l) => notes.push(l));
function sayNotes(to: Pick<Ui, "line" | "mark"> = ui): void {
  for (const n of notes.splice(0)) to.line(`${ui.mark("warn")} ${n.split(homedir()).join("~").replace(/\s+/g, " ").replace("✖ ", "")}`);
}

/** Explains a failure (src/cli/errors.ts): what happened, what to try (unless `said`), the page's link and the local log. */
function explainFailure(failure: Failure, said = false): void {
  ui.line();
  explain(ui, [failure], { said, layout: currentPlatform().layout, dataDir: dataDirOf() });
}

/** Ends a step's spinner with its failure, in full. */
function endFailed(s: Spinner, failure: Failure): void {
  const { text, more } = failureLines(failure, { again: true });
  s.end("fail", text, more);
  explainFailure(failure, true);
}

/**
 * Runs a command under a spinner on a terminal: what it logs is the spinner's progress line. When it ends,
 * the last thing it logged (or `text`) gets the mark for its exit code (0 a tick, KEPT a warning, else a
 * cross, unless `states` says otherwise), with the rest of that and what it logged before under it.
 * Without a terminal it prints the same lines, once, when it ends. With an error `code`, a failure prints
 * one line and is explained (explainFailure): what it logged goes into the link and the log, not the screen.
 */
async function stepped(title: string, run: (log: Log) => Promise<number | void> | number | void, text?: (code: number) => string | undefined, states: Record<number, State> = {}, error?: ErrorCode): Promise<number> {
  const calls: string[] = [];
  const s = ui.spin(title);
  const lines = (list: string[]) => list.flatMap((l) => l.split("\n"));
  let code: number;
  try {
    code =
      (await run((l) => {
        calls.push(l);
        s.update(l);
      })) ?? 0;
  } catch (e) {
    const known = e instanceof CleatError ? e : null;
    if (error) endFailed(s, { code: error, message: plainError(e), ...(known?.hint ? { hint: known.hint } : {}), ...(known?.run ? { run: known.run } : {}), step: title, details: [...lines(calls), known?.details ?? detailsOf(e)].join("\n") });
    else s.end("fail", `${title}: ${errorText(e)}`, lines(calls));
    return 1;
  }
  const state = states[code] ?? (code === 0 ? "ok" : code === runner.KEPT ? "warn" : "fail");
  if (state === "fail" && error) {
    const all = lines(calls);
    endFailed(s, { code: error, message: all[0] ?? `exit code ${code}`, step: title, details: all.join("\n") });
    return code;
  }
  const head = text?.(code);
  if (head !== undefined) s.end(state, head, lines(calls));
  else {
    const [first = title, ...rest] = lines(calls.slice(-1));
    s.end(state, first, [...rest, ...lines(calls.slice(0, -1))]);
  }
  return code;
}

/**
 * Points the app at the runner that runs now, whose address the config's port decides; returns whether a running app was
 * stopped for it. `explicit`: the command is about the app (up, setup). Else only for the person's own runner: one that
 * the environment gives a config, data or port of its own (a test, a second one) is not the app's.
 */
async function follow(explicit = true): Promise<boolean> {
  if (!explicit && (process.env.CLEAT_CONFIG || process.env.CLEAT_DATA_DIR || process.env.CLEAT_PORT)) return false;
  const url = await runner.runnerUrl();
  return url ? followRunner(url) : false;
}

/** After `start` and `restart`: an app that runs follows the runner to its new port at once. The runner is up either way. */
async function followed(code: number): Promise<number> {
  if (code !== 0 && code !== runner.KEPT) return code;
  try {
    if (await follow(false)) await startAndWait(false);
  } catch (e) {
    notes.push(`The app didn't follow the runner to its address: ${errorText(e)}. cleat up tries again`);
  }
  return code;
}

const startShell = async () => {
  const platform = currentPlatform();
  // It says what is wrong itself when it can't start: asked here is only what a yes can mend.
  if (!platform.unavailable()) await allowSandbox(ui, platform.shellPaths(), platform);
  return starting();
};

const starting = () => stepped("Starting the app", async () => (await follow(), startAndWait(false)), (code) => (code === 0 ? "App started: its icon is in the tray" : undefined), {}, "shell-start");

const shellInstall = (platform = currentPlatform()) =>
  stepped("Installing the shell", (log) => installCurrentShell(platform, log), (code) => (code === 0 ? "shell installed" : undefined), {}, "shell-install");

/** Each command gets the words after its name and may return an exit code. */
const commands: Record<string, (rest: string[]) => Promise<number | void> | number | void> = {
  start: (rest) => {
    if (rest.some((a) => a !== "--login-env")) usageError(`start takes --login-env, not ${rest.join(" ")}`);
    return stepped("Starting the runner", async (log) => followed(await runner.start(process.env, log, { loginEnv: rest.includes("--login-env") })), undefined, {}, "runner-start");
  },
  restart: (rest) => {
    if (rest.some((a) => a !== "--force")) usageError(`restart takes --force, not ${rest.join(" ")}`);
    return stepped("Restarting the runner", async (log) => followed(await runner.restart(process.env, log, { force: rest.includes("--force") })), undefined, {}, "runner-start");
  },
  stop: () => stepped("Stopping the runner", (log) => runner.stop(process.env, log)),
  status: () => stepped("Asking the runner", (log) => runner.status(process.env, log), undefined, { 1: "skip" }),
  logs: () => runner.logs(),
  resume: (rest) => resume(rest[0]),
  add: async (rest) => {
    const result = await addWorkspace(rest[0], { runnerUrl: () => runner.runnerUrl() });
    if ("error" in result) {
      ui.line(`${ui.mark("fail")} ${result.error}`);
      return 1;
    }
    const where = (w: { path: string }) => w.path.split(homedir()).join("~");
    if ("already" in result) {
      ui.line(`${ui.mark("skip")} ${where(result.already)} is a workspace already: ${result.already.name}`);
      return 0;
    }
    ui.line(`${ui.mark("ok")} added ${result.added.name}: ${where(result.added)}`);
    ui.line(`  ${result.via === "runner" ? "it is in the pop-up now" : "the runner is not running: it has it when it starts"}. Rename or reorder it in Settings → Workspaces`);
  },
  up: async () => {
    // A runner kept because sessions are in the way still serves: the shell is brought up to date, and the exit code says so.
    const code = await stepped("Starting the runner", (log) => runner.start(process.env, log), undefined, {}, "runner-start");
    if (code !== 0 && code !== runner.KEPT) return code;
    const platform = currentPlatform();
    const unavailable = platform.unavailable();
    if (unavailable) {
      ui.line(`${ui.mark("skip")} ${unavailable}: only the runner was started`);
      return code;
    }
    // installCurrentShell(platform, under a spinner): stops an outdated shell first.
    if ((await shellInstall(platform)) !== 0) return 1;
    return (await startShell()) || code;
  },
  setup: async (rest) => {
    const parsed = parseSetupArgs(rest);
    if (!parsed.ok) usageError(parsed.error);
    const { options } = parsed;
    const platform = currentPlatform();
    const ask = !options.yes && term.interactive ? await clackAsk(promptOutput(term)) : DEFAULTS;
    const version = ((await Bun.file(join(import.meta.dir, "..", "package.json")).json()) as { version?: string }).version;
    const listed = makeUi({ term, ...(options.yes ? { margin: true } : { guide: true }), stopped: STOPPED[process.env.CLEAT_INSTALLER ? "line" : "setup"] });
    return setup(
      options,
      platform,
      {
        link: (dir, log) => linkCommand(dir, process.env, log),
        installShell: (log) => installCurrentShell(platform, log),
        startRunner: (log) => runner.start(process.env, log),
        runnerUrl: () => runner.runnerUrl(),
        allowSandbox: (u) => allowSandbox(u, platform.shellPaths(), platform),
        startShell: async (open) => {
          await follow();
          await startAndWait(open, platform);
        },
        login: async (on) => (await login(on ? "on" : "off", undefined, platform)).openAtLogin === true,
        agentLogin: (agent) => agentLogin(agent),
      },
      ask,
      { ui: listed, probes: machineProbes(platform), version, noted: () => sayNotes(listed), command: () => commandNote(process.env, homedir()) },
    );
  },
  uninstall: (rest) => {
    const options = parseUninstallArgs(rest);
    if (!options) usageError(`uninstall takes --purge and --link-dir <folder>, not ${rest.join(" ")}`);
    const platform = currentPlatform();
    const kind = installKind();
    const installed = () => {
      try {
        return isInstalled(platform.shellPaths());
      } catch {
        return false;
      }
    };
    return uninstall(options, platform, {
      shellInstalled: installed,
      loginOff: async () => {
        await login("off", undefined, platform);
      },
      stopShell: () => stopAndWait(platform.shellPaths(), pidFile(platform.settingsFile()), undefined, platform),
      removeShell: () => removeShell(undefined, platform),
      stopRunner: () => runner.stop(),
      unlink: (dir) => unlink(dir),
    }, process.env, undefined, kind === "package" ? { kind, name: packageName() } : { kind, folder: APP });
  },
  "shell install": () =>
    stepped("Installing the shell", async (log) => {
      await install(undefined, log);
      writeRunnerLocation(undefined, undefined, log);
    }, (code) => (code === 0 ? "shell installed" : undefined), {}, "shell-install"),
  "shell start": startShell,
  doctor: async (rest) => {
    const options = parseDoctorArgs(rest);
    if (!options) usageError(`doctor takes --json, not ${rest.join(" ")}`);
    if (options.json) return doctor(process.env, console.log, undefined, undefined, options, ui);
    const said: string[] = [];
    const code = await doctor(process.env, (l) => (said.push(l), console.log(l)), undefined, undefined, options, ui);
    if (code !== 0) {
      const missing = said.map(stripAnsi).filter((l) => /^\s*[✗x] (?!missing)/.test(l)).map((l) => l.replace(/^\s*[✗x]\s+/, "").replace(/\s{2,}/g, ": "));
      explainFailure({ code: "doctor-failed", message: missing.join("; ") || "a check that Cleat needs failed (above)", step: "doctor", details: said.map(stripAnsi).join("\n") });
    }
    return code;
  },
  "shell stop": async () => {
    await stop();
    ui.line(`${ui.mark("ok")} the shell was asked to quit`);
  },
  "shell login": async (rest) => {
    const action = parseLogin(rest[0]);
    if (!action || rest.length !== 1) usageError("shell login takes on, off or status");
    const { openAtLogin } = await login(action);
    ui.line(`${ui.mark(openAtLogin ? "ok" : "skip")} start on login is ${openAtLogin ? "on" : "off"}`);
  },
  login: (rest) => {
    const agent = parseLoginAgent(rest);
    if (!agent) usageError(`login takes claude or codex, not ${rest.join(" ")}`);
    return agentLogin(agent);
  },
  update: (rest) => {
    const options = parseUpdateArgs(rest);
    if (!options) usageError(`update takes --to <version>, such as --to 0.3.0, not ${rest.join(" ")}`);
    return update((l) => ui.line(`${ui.mark("ok")} ${l}`), options);
  },
  link: (rest) => link(rest[0]),
  unlink: (rest) => unlink(rest[0]),
  help: () => console.log(usage()),
  "plugin new": async (rest) => {
    if (rest.length !== 1) usageError("plugin new takes a name, such as hacker-news");
    const made = newPlugin(rest[0]!);
    if ("error" in made) {
      ui.line(`${ui.mark("fail")} ${made.error}`);
      return 1;
    }
    ui.line(`${ui.mark("ok")} wrote ${made.file}`);
    // A running runner reads it at once; it starts on, as the person's own plugins do.
    const url = await runner.runnerUrl();
    const reloaded = url
      ? await fetch(new URL("/api/plugins/reload", url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then((r) => r.ok, () => false)
      : false;
    ui.line(reloaded ? `${ui.mark("ok")} the runner loaded it: its tab is in the dock` : `${ui.mark("skip")} the runner is not running: it loads the plugin when it starts`);
    ui.line(`  edit it, then Settings → Plugins → Reload plugins. How: docs/plugins.md`);
  },
  "plugin login": async (rest) => {
    if (rest.length !== 1) usageError("plugin login takes a plugin's name");
    const output = promptOutput(term);
    const p = await import("@clack/prompts");
    const result = await loginPlugin(rest[0]!, {
      openUrl: (url) => openUrl(url, (l) => ui.line(l)),
      log: (...parts) => ui.line(parts.map(String).join(" ")),
      input: async (message, o = {}) => {
        if (!term.interactive) return o.initial ?? "";
        const out = { output: output as NodeJS.WriteStream, message };
        const choices = o.choices ?? [];
        const v = choices.length
          ? await p.select({ ...out, options: choices.map((c) => ({ value: c.value, label: c.label ?? c.value })), ...(choices.some((c) => c.value === o.initial) ? { initialValue: o.initial } : {}) })
          : o.secret
            ? await p.password(out)
            : await p.text({ ...out, initialValue: o.initial });
        return p.isCancel(v) ? "" : String(v ?? "");
      },
    });
    if ("error" in result) {
      ui.line(`${ui.mark("fail")} ${result.error}`);
      return 1;
    }
    ui.line(`${ui.mark("ok")} ${result.done}`);
    // The runner works the tab's view out again at once, signed in now.
    const url = await runner.runnerUrl();
    if (url) await fetch(new URL(`/api/plugins/${rest[0]}/view?fresh=1`, url)).catch(() => {});
  },
  "shell selftest": async () => {
    process.exitCode = await (await import("./shell/selftest-run")).selfTestRun();
  },
};

const words = process.argv.slice(2);
// The first plain `cleat`, before there is a config: setup.
const picked = words.length === 0 && firstRun() ? { name: "setup", rest: [] } : pick(words, Object.keys(commands));
if (!picked) usageError(`unknown command: ${words.join(" ")}`);
const { name, rest } = picked;
/** How many words each command takes after its name; the others take none. */
const takes: Record<string, number> = { add: 1, setup: Infinity, uninstall: Infinity, login: 1, start: 1, restart: 1, resume: 1, doctor: 1, update: 2, "shell login": 1, "plugin new": 1, "plugin login": 1, link: 1, unlink: 1 };
if (rest.length > (takes[name] ?? 0)) usageError(`${name} does not take ${rest.join(" ")}`);
try {
  const code = await commands[name]!(rest);
  if (typeof code === "number") process.exitCode = code;
} catch (e) {
  // Nothing expected this: said in plain words, with the stack in the link and the log rather than on the screen.
  explainFailure({ code: "unexpected", message: plainError(e), step: `cleat ${name}`, details: detailsOf(e) });
  sayNotes();
  process.exit(1);
}
sayNotes();

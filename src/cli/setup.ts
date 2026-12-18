// `cleat setup`: from a fresh install (bun install -g, or a clone) to a running app, as a guided flow (docs/decisions/D0030).
// 1. Requirements: a spinner per check. 2. Workspaces. 3. Hotkeys. 4. Permissions. 5. Start at login. 6. Plugins (setup-plugins.ts).
// Then the work, a spinner per step and a checklist, and an outro with what to do next.
// Every answer is asked before anything is written; the config is written once, atomically, at the start of the work.
// What it does to the machine (Actions) and how it asks (Ask) are passed in, so tests run the whole flow.
// The install line runs it with --yes: a new config is then marked as a first run, and the shell opens the
// first run, in the notch, for the rest (D0079, D0085). Answered here, on a terminal or with flags, the mark is taken away.
import { existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { defaultHotkeys, type ShellOs } from "../../shell/src/os";
import { configPath, dataDirOf, DEFAULT_CONFIG, expandHome, loadConfig, SettingsSchema, type StoredSettings } from "../runner/config";
import { writeSettings } from "../runner/settings";
import { clearFirstRun, markFirstRun, MAX_SUGGESTIONS, suggestWorkspaces } from "../runner/welcome";
import type { PermissionMode } from "../shared/protocol";
import type { Platform } from "../shell/platform";
import { claudeCommand, commandsFor, firstLine, prerequisites, type Check, type Probes } from "./doctor";
import { detailsOf, explain, plainError, type Failure } from "./errors";
import { acceleratorError, keycaps, makeUi, stripAnsi, type Ui } from "./ui";
import { accountsLine, parsePluginsFlag, pluginChoices, pluginOffers, unknownPlugins, writePlugins } from "./setup-plugins";

type Env = Record<string, string | undefined>;
type Workspace = StoredSettings["workspaces"][number];

/** What a prompt gives back when the person pressed Esc or Ctrl+C. */
export const CANCEL: unique symbol = Symbol("cancel");
export type Cancel = typeof CANCEL;

export interface Choice<T> {
  value: T;
  label: string;
  hint?: string;
}

/** How setup asks: clack's prompts on a terminal, or (--yes) each question's initial value at once. */
export interface Ask {
  multiselect<T>(o: { message: string; options: Choice<T>[]; initial: T[] }): Promise<T[] | Cancel>;
  select<T>(o: { message: string; options: Choice<T>[]; initial: T }): Promise<T | Cancel>;
  /** `validate` returns why the text will not do, or undefined when it will. */
  text(o: { message: string; initial?: string; placeholder?: string; validate?: (value: string) => string | undefined }): Promise<string | Cancel>;
  confirm(o: { message: string; initial: boolean }): Promise<boolean | Cancel>;
}

/** --yes: every question takes its initial value. */
export const DEFAULTS: Ask = {
  multiselect: async (o) => o.initial,
  select: async (o) => o.initial,
  text: async (o) => o.initial ?? "",
  confirm: async (o) => o.initial,
};

/** The terminal's prompts: @clack/prompts, writing through `output` (colour codes taken out when colour is off). */
export async function clackAsk(output: NodeJS.WritableStream): Promise<Ask> {
  const p = await import("@clack/prompts");
  const out = { output: output as NodeJS.WriteStream };
  const back = <T>(v: T | symbol): T | Cancel => (p.isCancel(v) ? CANCEL : (v as T));
  // clack's Option type is conditional on the value; ours are plain { value, label, hint }.
  type Options = Parameters<typeof p.select>[0]["options"];
  return {
    multiselect: async (o) => back(await p.multiselect({ ...out, message: o.message, options: o.options as unknown as Options, initialValues: o.initial as never, required: false })) as never,
    select: async (o) => back(await p.select({ ...out, message: o.message, options: o.options as unknown as Options, initialValue: o.initial as never })) as never,
    text: async (o) => back<string>(await p.text({ ...out, message: o.message, initialValue: o.initial, placeholder: o.placeholder, validate: o.validate ? (v) => o.validate!(v ?? "") : undefined })),
    confirm: async (o) => back<boolean>(await p.confirm({ ...out, message: o.message, initialValue: o.initial })),
  };
}

// --- Workspaces ---

// The folders suggested are the first run's too (D0079): welcome.ts has them.
export { MAX_SUGGESTIONS, suggestWorkspaces };

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** A folder to add, and the name it was given (else it is named after the folder). */
export interface WorkspaceEntry {
  path: string;
  name?: string;
}

/** One --workspace: `name=path` or a path alone (~ allowed). The path must be a folder. */
export function parseWorkspaceFlag(value: string, cwd = process.cwd()): { ok: true; entry: WorkspaceEntry } | { ok: false; error: string } {
  const eq = value.indexOf("=");
  // A name has no slash: "a=b/c" names b/c "a", while "./x=y" is a path with an = in it.
  const named = eq > 0 && !value.slice(0, eq).includes("/");
  const name = named ? value.slice(0, eq).trim() : undefined;
  const raw = named ? value.slice(eq + 1) : value;
  if (named && name === "") return { ok: false, error: `--workspace ${value}: the name before = is empty` };
  if (raw.trim() === "") return { ok: false, error: `--workspace ${value}: no folder given` };
  const path = resolve(cwd, expandHome(raw.trim()));
  if (!isDir(path)) return { ok: false, error: `--workspace ${value}: no folder at ${path}` };
  return { ok: true, entry: name ? { path, name } : { path } };
}

/** The name a folder gets: its own name (home for /), with -2, -3 when that is taken. */
export function nameFor(path: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = basename(path) || "home";
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

/**
 * Workspaces for folders, in order: each with the name it was given, else the one it has in the config, else
 * one after its folder. One already in the config keeps its permission mode and agent.
 */
export function workspacesFor(entries: (WorkspaceEntry | string)[], existing: Workspace[] = []): Workspace[] {
  const out: Workspace[] = [];
  const taken = new Set<string>();
  for (const e of entries) {
    const { path, name: given } = typeof e === "string" ? { path: e, name: undefined } : e;
    if (out.some((w) => w.path === path)) continue;
    const before = existing.find((w) => resolve(expandHome(w.path)) === path);
    let name = given ?? before?.name ?? nameFor(path, taken);
    if (taken.has(name)) name = nameFor(name, taken);
    taken.add(name);
    out.push({ name, path, ...(before?.permissionMode ? { permissionMode: before.permissionMode } : {}), ...(before?.agent ? { agent: before.agent } : {}) });
  }
  return out;
}

/** The OS the shell runs on, for its hotkeys' defaults. */
export function shellOsOf(platform: Platform): ShellOs {
  return platform.layout === "windows-wsl" ? "windows" : platform.layout;
}

// --- Options ---

export interface SetupOptions {
  /** Take every default without asking. */
  yes: boolean;
  /** --workspace: these folders, without asking. The first is the default. */
  workspaces?: WorkspaceEntry[];
  /** --link-dir: where the command's link goes (else the folder bun is in). */
  linkDir?: string;
  /** --no-login: start at login off, without asking (else it is asked, and on by default). */
  login?: boolean;
  /** --permission-mode: auto, or default (ask for everything). */
  permissionMode?: PermissionMode;
  /** --hotkey, --snip-hotkey and --chat-hotkey: Electron accelerators. */
  hotkey?: string;
  snipHotkey?: string;
  /** Not one of the flags a script must give: left out, the chat's hotkey is its default (D0046). */
  chatHotkey?: string;
  /** --plugins: the built-in plugins to turn on, the others off (D0091). Left out: asked, or (--yes, a script) left as they are. */
  plugins?: string[];
}

const VALUED = ["--workspace", "--link-dir", "--permission-mode", "--hotkey", "--snip-hotkey", "--chat-hotkey", "--plugins"];

/**
 * The words after `setup`. Each valued flag takes the next word or `--flag=value`. An error says which
 * word is wrong: an unknown flag, a missing value, a folder that is not there, a hotkey Electron would refuse.
 */
export function parseSetupArgs(words: string[], cwd = process.cwd()): { ok: true; options: SetupOptions } | { ok: false; error: string } {
  const options: SetupOptions = { yes: false };
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const eq = word.indexOf("=");
    const flag = word.startsWith("--") && eq > 0 ? word.slice(0, eq) : word;
    if (flag === "--yes" || flag === "-y") options.yes = true;
    else if (flag === "--no-login") options.login = false;
    else if (VALUED.includes(flag)) {
      const value = flag !== word ? word.slice(eq + 1) : words[++i];
      if (value === undefined || (flag === word && value.startsWith("--"))) return { ok: false, error: `${flag} needs a value` };
      if (flag === "--workspace") {
        const w = parseWorkspaceFlag(value, cwd);
        if (!w.ok) return w;
        (options.workspaces ??= []).push(w.entry);
      } else if (flag === "--link-dir") options.linkDir = value;
      else if (flag === "--plugins") {
        const p = parsePluginsFlag(value);
        if (!p.ok) return p;
        options.plugins = p.ids;
      }
      else if (flag === "--permission-mode") {
        const mode = ({ auto: "auto", default: "default", ask: "default" } as const)[value as "auto"];
        if (!mode) return { ok: false, error: `--permission-mode ${value}: use auto, or default (ask for everything)` };
        options.permissionMode = mode;
      } else {
        const why = acceleratorError(value);
        if (why) return { ok: false, error: `${flag} ${value}: ${why}` };
        options[flag === "--hotkey" ? "hotkey" : flag === "--snip-hotkey" ? "snipHotkey" : "chatHotkey"] = value.trim();
      }
    } else return { ok: false, error: `unknown option: ${word}` };
  }
  return { ok: true, options };
}

/** The flags that answer a question each: without a terminal, setup needs --yes or all of them. Start at login needs none: it is on unless --no-login. */
export function unanswered(options: SetupOptions): string[] {
  const missing: string[] = [];
  if (!options.workspaces) missing.push("--workspace");
  if (options.hotkey === undefined) missing.push("--hotkey");
  if (options.snipHotkey === undefined) missing.push("--snip-hotkey");
  if (options.permissionMode === undefined) missing.push("--permission-mode");
  return missing;
}

/** True when there is no config yet: plain `cleat` then runs setup. */
export function firstRun(env: Env = process.env): boolean {
  return !existsSync(configPath(env));
}

// --- The flow ---

/** What setup does to the machine. Each step's lines go to `log` (a spinner's progress line on a terminal). */
export interface Actions {
  /** Puts the command on the PATH; returns link's exit code. */
  link(dir: string | undefined, log: (line: string) => void): number;
  /** Installs the shell, or installs it again when it is older than the repo's, and writes where the runner lives. */
  installShell(log: (line: string) => void): Promise<void>;
  /** Starts the runner; returns start's exit code. */
  startRunner(log: (line: string) => void): Promise<number>;
  /** The URL of the runner that answers, for the outro. */
  runnerUrl(): Promise<string | null>;
  /** Starts the shell; with `prompt` it opens the pop-up (a running shell is handed it). */
  startShell(prompt: boolean): void;
  /** Turns start at login on or off; returns whether it is on. */
  login(on: boolean): Promise<boolean>;
  /** Runs the agent's own login on this terminal (`cleat login`); returns its exit code. Optional: without it setup only says the command. */
  agentLogin?(agent: "claude" | "codex"): Promise<number>;
}

/** The exit code of start that means a runner with other code was kept (runner.KEPT): setup goes on. */
const KEPT = 3;
/** The exit codes: a Ctrl+C or Esc; a question with no terminal to ask it on. */
export const CANCELLED = 130;
export const NO_TERMINAL = 2;

/** The prerequisites without which setup stops. The login only warns: sessions fail until it is done, but nothing else does. */
const BLOCKING = ["bun", "Claude Code"];

const PERMISSION_CHOICES: Choice<PermissionMode>[] = [
  { value: "auto", label: "Auto (recommended)", hint: "a classifier lets routine tool calls run and asks you about the rest" },
  { value: "default", label: "Ask for everything", hint: "every tool call that needs permission waits for your Allow in the chat" },
];

const ADD = "\0add";

export interface SetupContext {
  env?: Env;
  probes?: Pick<Probes, "output" | "codex" | "warm" | "claude">;
  home?: string;
  ui?: Ui;
  /** The version in the intro: package.json's. */
  version?: string;
  /** Whether questions can be asked: a terminal (ui.term.interactive), or --yes. Tests pass true with a scripted Ask. */
  interactive?: boolean;
}

/** Runs setup. Returns the exit code: 0, 1 when something failed, 2 with no terminal to ask on, 3 when a runner was kept, 130 when cancelled. */
export async function setup(options: SetupOptions, platform: Platform, actions: Actions, ask: Ask, context: SetupContext = {}): Promise<number> {
  const env = context.env ?? process.env;
  const home = context.home ?? homedir();
  // Asking draws clack's frame, so the lines join it; --yes is a calm list, two spaces in.
  const ui = context.ui ?? makeUi(options.yes ? { margin: true } : { guide: true });
  const interactive = options.yes || (context.interactive ?? ui.term.interactive);
  const probes = context.probes ?? { output: firstLine, codex: () => null };
  const { c } = ui;
  const asking = !options.yes;
  const failures: Failure[] = [];
  const explainAll = () => explain(ui, failures, { layout: platform.layout, dataDir: dataDirOf(env), home });

  if (!interactive) {
    const missing = unanswered(options);
    if (missing.length > 0) {
      ui.line(`${ui.mark("fail")} setup needs a terminal to ask its questions, and this is not one`);
      ui.line(`  pass --yes to take every default, or answer them with ${missing.join(", ")}`);
      return NO_TERMINAL;
    }
  }
  /** Ends the flow at a cancelled prompt: nothing has been written yet. */
  const cancelled = () => {
    ui.outro(`${c.red(ui.m.cancel)} cancelled: nothing was written`);
    return CANCELLED;
  };

  // The install line has said who it is already (CLEAT_INSTALLER): its lines and these are one list.
  if (asking) ui.intro(`Cleat setup${context.version ? `  ${c.dim(context.version)}` : ""}`);
  else if (!env.CLEAT_INSTALLER) {
    ui.line(`${c.bold("Cleat")}${context.version ? `  ${c.dim(context.version)}` : ""}`);
    ui.line();
  }

  // Requirements: one line, unless something is missing.
  let list: Check[];
  for (;;) {
    list = await requirements(ui, platform, probes);
    const blocking = list.filter((ch) => BLOCKING.includes(ch.name) && !ch.ok);
    if (blocking.length === 0) break;
    const details = blocking.map((ch) => `${ch.name}: ${ch.detail}\nfix: ${ch.fix}`).join("\n");
    ui.line();
    explain(ui, [{ code: "claude-missing", message: blocking.map((ch) => `${ch.name}: ${ch.detail}`).join("; "), step: "setup: checking requirements", details }], { layout: platform.layout, dataDir: dataDirOf(env), home });
    if (options.yes || !interactive) return 1;
    const again = await ask.select({ message: "Once it is fixed", options: [{ value: true, label: "Check again" }, { value: false, label: "Quit" }], initial: true });
    if (again === CANCEL) return cancelled();
    if (!again) {
      ui.outro("run cleat setup again once it is fixed");
      return 1;
    }
  }
  const claudeLogin = list.find((ch) => ch.name === "Claude Code login");
  if (claudeLogin && !claudeLogin.ok) {
    // The login is Claude Code's own (a browser page, or a key): offered here on a terminal, never run without a yes.
    const now = asking && interactive && actions.agentLogin ? await ask.confirm({ message: "Sign in to Claude Code now? (it opens a page in your browser)", initial: true }) : false;
    if (now === CANCEL) return cancelled();
    const loggedIn = now && (await actions.agentLogin!("claude")) === 0 && (await requirements(ui, platform, probes, true)).some((ch) => ch.name === "Claude Code login" && ch.ok);
    if (loggedIn) ui.line(`${ui.mark("ok")} Signed in to Claude Code`);
    else {
      const unsure = claudeLogin.detail.startsWith("couldn't check");
      // With --yes the app's first run has Sign in as its first step (D0085).
      const how = options.yes ? "you'll sign in from the notch" : `run ${c.cyan("cleat login")} when you're ready`;
      ui.line(`${ui.mark("warn")} ${unsure ? "Couldn't check the Claude Code sign-in" : "Not signed in to Claude Code yet"}  ${c.dim(unsure ? `${how}; cleat doctor says why` : how)}`);
    }
  }

  // A missing config is not written here (loadConfig would write the default one): nothing is, until every answer is in.
  const path = configPath(env);
  let current: StoredSettings;
  try {
    current = existsSync(path) ? loadConfig(env).settings : SettingsSchema.parse(DEFAULT_CONFIG);
  } catch (e) {
    failures.push({ code: "config-read", message: `${tilde(path, home)}: ${plainError(e, home)}`, step: "setup: reading the settings", details: detailsOf(e) });
    ui.line();
    explainAll();
    return 1;
  }

  // Workspaces.
  let entries: WorkspaceEntry[];
  if (options.workspaces) {
    entries = options.workspaces;
  } else {
    const kept = current.workspaces.map((w) => resolve(expandHome(w.path))).filter(isDir);
    const suggested = suggestWorkspaces(home).filter((p) => !kept.includes(p));
    if (options.yes) entries = kept.map((path) => ({ path }));
    else {
      const picked = await ask.multiselect<string>({
        message: "Which folders can sessions run in? (space to toggle, enter to confirm)",
        options: [...kept, ...suggested].map((p) => ({ value: p, label: tilde(p, home), hint: kept.includes(p) ? "in the config" : undefined })).concat([{ value: ADD, label: "Add a folder…", hint: "type its path" }]),
        initial: kept,
      });
      if (picked === CANCEL) return cancelled();
      entries = picked.filter((p) => p !== ADD).map((path) => ({ path }));
      if (picked.includes(ADD)) {
        const added = await addFolders(ask, entries, current.workspaces, home);
        if (added === CANCEL) return cancelled();
        entries.push(...added);
      }
    }
  }
  let workspaces = workspacesFor(entries, current.workspaces);
  if (workspaces.length > 1 && !options.workspaces && !options.yes) {
    const first = await ask.select({ message: "Which one does the pop-up pick first?", options: workspaces.map((w) => ({ value: w.name, label: w.name, hint: tilde(w.path, home) })), initial: workspaces[0]!.name });
    if (first === CANCEL) return cancelled();
    workspaces = [...workspaces.filter((w) => w.name === first), ...workspaces.filter((w) => w.name !== first)];
  }

  // Hotkeys.
  const defaults = defaultHotkeys(shellOsOf(platform));
  let hotkey = options.hotkey ?? current.shell?.hotkey ?? defaults.hotkey;
  let snipHotkey = options.snipHotkey ?? current.shell?.snipHotkey ?? defaults.snipHotkey;
  let chatHotkey = options.chatHotkey ?? current.shell?.chatHotkey ?? defaults.chatHotkey;
  if (!options.yes && (options.hotkey === undefined || options.snipHotkey === undefined)) {
    ui.line();
    for (const l of hotkeyLines(ui, hotkey, snipHotkey, chatHotkey)) ui.line(l);
    const keep = await ask.select({ message: "Keep these hotkeys?", options: [{ value: true, label: "Keep them" }, { value: false, label: "Change them" }], initial: true });
    if (keep === CANCEL) return cancelled();
    if (!keep) {
      const validate = (v: string) => acceleratorError(v) ?? undefined;
      if (options.hotkey === undefined) {
        const h = await ask.text({ message: "New task hotkey (an Electron accelerator, such as Control+Alt+Space)", initial: hotkey, validate });
        if (h === CANCEL) return cancelled();
        hotkey = h.trim();
      }
      if (options.snipHotkey === undefined) {
        const s = await ask.text({ message: "Snip hotkey", initial: snipHotkey, validate: (v) => validate(v) ?? (v.trim().toLowerCase() === hotkey.toLowerCase() ? "the new task hotkey is already this" : undefined) });
        if (s === CANCEL) return cancelled();
        snipHotkey = s.trim();
      }
      if (options.chatHotkey === undefined) {
        const taken = (v: string) => (v.trim().toLowerCase() === hotkey.toLowerCase() ? "the new task hotkey is already this" : v.trim().toLowerCase() === snipHotkey.toLowerCase() ? "the snip hotkey is already this" : undefined);
        const t = await ask.text({ message: "Chat hotkey (opens the chat in the notch)", initial: chatHotkey, validate: (v) => validate(v) ?? taken(v) });
        if (t === CANCEL) return cancelled();
        chatHotkey = t.trim();
      }
    }
  }

  // Permissions.
  let permissionMode: PermissionMode = options.permissionMode ?? current.permissionMode;
  if (options.permissionMode === undefined && !options.yes) {
    const mode = await ask.select({ message: "How should sessions ask for permission?", options: PERMISSION_CHOICES, initial: permissionMode });
    if (mode === CANCEL) return cancelled();
    permissionMode = mode;
  }

  // Start at login.
  let startOnLogin = options.login ?? true;
  if (options.login === undefined && !options.yes) {
    const on = await ask.confirm({ message: "Start Cleat when you log in?", initial: true });
    if (on === CANCEL) return cancelled();
    startOnLogin = on;
  }

  // Plugins (D0091): tabs for the notch. Under --yes the first run in the island offers them.
  const offers = await pluginOffers(existsSync(path) ? loadConfig(env).plugins : {});
  let pluginsOn = options.plugins ?? offers.filter((o) => o.on).map((o) => o.id);
  if (options.plugins) for (const id of unknownPlugins(offers, options.plugins)) ui.line(`${ui.mark("warn")} No built-in plugin is called ${id}`);
  else if (asking && interactive && offers.length) {
    const picked = await ask.multiselect<string>({ message: "Which plugins get a tab in the notch? (space to toggle, enter to confirm; Settings → Plugins changes them later)", options: pluginChoices(offers), initial: pluginsOn });
    if (picked === CANCEL) return cancelled();
    pluginsOn = picked;
  }

  // The work: every answer is in, so the config is written first, at once. One line per step.
  if (asking) ui.line();
  let kept = false;

  const settings: StoredSettings = { ...current, permissionMode, workspaces, shell: { hotkey, snipHotkey, chatHotkey, dock: current.shell?.dock ?? true, startOnLogin } };
  // A new config taken with --yes (the install line) is finished in the island (D0085); answers given here are the person's already (D0079).
  const fresh = !existsSync(path);
  const welcome = options.yes && fresh;
  const written = await ui.task(
    "Saving your settings",
    async () => {
      mkdirSync(dirname(path), { recursive: true });
      writeSettings(path, settings);
      writePlugins(path, offers, pluginsOn);
      if (welcome) markFirstRun(dataDirOf(env));
      else if (!options.yes) clearFirstRun(dataDirOf(env));
      return true;
    },
    () => ({ state: "ok", text: "Settings saved" }),
    (e) => {
      const why = plainError(e, home);
      failures.push({ code: "config-write", message: why.includes("(") ? why : `${why} (${tilde(path, home)})`, step: "setup: saving the settings", details: `${path}\n${detailsOf(e)}` });
      return { state: "fail", text: "Settings not saved" };
    },
  );
  if (written === undefined) return finish(ui, explainAll, 1);

  const linkLines: string[] = [];
  await ui.task(
    "Linking the cleat command",
    async (update) => actions.link(options.linkDir, (l) => (linkLines.push(l), update(l))),
    (code) => {
      if (code !== 0) {
        failures.push({ code: "link-failed", message: linkLines.at(-1) ?? `link exited with code ${code}`, step: "setup: linking the command", details: linkLines.join("\n") });
        return { state: "fail", text: "cleat command not linked" };
      }
      const off = linkLines.find((l) => l.includes("not on the PATH"));
      return off ? { state: "warn", text: `cleat command linked  ${c.dim("(its folder isn't on your PATH: open a new terminal, or add it)")}` } : { state: "ok", text: "cleat command linked" };
    },
    (e) => {
      failures.push({ code: "link-failed", message: plainError(e, home), step: "setup: linking the command", details: [...linkLines, detailsOf(e)].join("\n") });
      return { state: "fail", text: "cleat command not linked" };
    },
  );

  const unavailable = platform.unavailable(env);
  let shellReady = false;
  if (unavailable) {
    ui.line(`${ui.mark("skip")} App skipped  ${c.dim(`(${unavailable})`)}`);
  } else {
    const shellLines: string[] = [];
    const done = await ui.task(
      "Installing the app",
      async (update) => (await actions.installShell((l) => (shellLines.push(l), update(l))), true),
      () => ({ state: "ok", text: "App installed" }),
      (e) => {
        failures.push({ code: "shell-install", message: plainError(e, home), step: "setup: installing the app", details: [...shellLines, detailsOf(e)].join("\n") });
        return { state: "fail", text: "App not installed" };
      },
    );
    shellReady = done === true;
  }

  const runnerLines: string[] = [];
  const code = await ui.task(
    "Starting the runner",
    async (update) => actions.startRunner((l) => (runnerLines.push(...l.split("\n")), update(l))),
    (code) => {
      if (code === 0) return { state: "ok", text: "Runner started" };
      if (code === KEPT) {
        kept = true;
        return { state: "warn", text: `Runner kept  ${c.dim("(sessions are running: cleat restart once they're done)")}` };
      }
      failures.push({ code: "runner-start", message: runnerLines[0] ?? `start exited with code ${code}`, step: "setup: starting the runner", details: runnerLines.join("\n") });
      return { state: "fail", text: "Runner not started" };
    },
    (e) => {
      failures.push({ code: "runner-start", message: plainError(e, home), step: "setup: starting the runner", details: [...runnerLines, detailsOf(e)].join("\n") });
      return { state: "fail", text: "Runner not started" };
    },
  );

  if (shellReady) {
    // --yes is for scripts: the shell starts, but nobody is there for a pop-up.
    await ui.task(
      "Starting the app",
      async () => (actions.startShell(!options.yes), true),
      () => ({ state: "ok", text: options.yes ? "App started" : "App started, opening the pop-up" }),
      (e) => {
        failures.push({ code: "shell-start", message: plainError(e, home), step: "setup: starting the app", details: detailsOf(e) });
        return { state: "fail", text: "App not started" };
      },
    );
    await ui.task(
      "Setting start at login",
      () => actions.login(startOnLogin),
      (on) => {
        if (on === startOnLogin) return { state: on ? "ok" : "skip", text: on ? "Starts when you log in" : "Won't start when you log in" };
        failures.push({ code: "login-item", message: `start at login is still ${on ? "on" : "off"}`, step: "setup: start at login" });
        return { state: "fail", text: "Start at login not set" };
      },
      (e) => {
        failures.push({ code: "login-item", message: plainError(e, home), step: "setup: start at login", details: detailsOf(e) });
        return { state: "fail", text: "Start at login not set" };
      },
    );
  }

  if (failures.length > 0) return finish(ui, explainAll, 1);

  const url = code === 0 || code === KEPT ? await actions.runnerUrl().catch(() => null) : null;
  const exit = kept ? KEPT : 0;
  const next = welcome
    ? shellReady
      ? "Cleat opened at the top of your screen: it walks you through signing in, workspaces, plugins and accounts."
      : `Finish in your browser: ${url ? `${url}/welcome` : "cleat start, then open /welcome on the URL it prints"}`
    : shellReady
      ? "Press the first one, type a task, and press Enter."
      : `The chat: ${url ?? "the URL cleat start prints"}`;
  const summary = [
    `${c.bold("Cleat is ready.")}`,
    "",
    ...hotkeyLines(ui, hotkey, snipHotkey, chatHotkey),
    ...(workspaces.length > 0 ? ["", `${c.dim("Workspaces")}  ${workspaces.map((w, i) => (i === 0 && workspaces.length > 1 ? `${w.name} ${c.dim("(default)")}` : w.name)).join(", ")}`] : []),
    "",
    `${c.dim("Next")}  ${next}`,
    ...(() => {
      const line = welcome ? null : accountsLine(offers, pluginsOn, !unavailable, url);
      return line ? [`${c.dim("Accounts")}  ${line}`] : [];
    })(),
    `${c.dim("Help")}  ${c.cyan("cleat doctor")} checks everything; settings are in the tray menu`,
  ];
  if (asking) ui.outro(summary.join("\n"));
  else {
    ui.line();
    for (const l of summary) ui.line(l);
  }
  return exit;
}

/** The three hotkeys, as keycaps with what each does. */
function hotkeyLines(ui: Ui, hotkey: string, snipHotkey: string, chatHotkey: string): string[] {
  return padded([hotkey, snipHotkey, chatHotkey].map((k) => keycaps(k, ui.c, ui.term.color))).map((k, i) => `${k}  ${ui.c.dim(["a new task, from anywhere", "snip part of the screen", "the chat in the notch"][i]!)}`);
}

/**
 * Requirements, under one spinner: a line with Claude Code's version when it is there; nothing when it is
 * missing (the caller explains it) or when `quiet` (a check again after signing in).
 */
async function requirements(ui: Ui, platform: Platform, probes: Pick<Probes, "output" | "codex" | "warm" | "claude">, quiet = false): Promise<Check[]> {
  const claude = claudeCommand(probes);
  // Only what setup acts on: Codex and git are optional, and cleat doctor shows them.
  const spinner = ui.spin("Checking Claude Code");
  await probes.warm?.(["bun", "Claude Code", "Claude Code login"].flatMap((n) => commandsFor(n, null, claude)));
  const list = prerequisites(platform, probes);
  const cc = list.find((ch) => ch.name === "Claude Code");
  if (quiet || !cc?.ok) spinner.clear();
  else {
    const version = /\d+\.\d+\.\d+/.exec(cc.detail)?.[0];
    spinner.end("ok", `Claude Code${version ? ` ${version}` : ""}`);
  }
  return list;
}

/** "Add a folder…": a path, checked to be a folder, then its name; again until the person says no more. */
async function addFolders(ask: Ask, picked: WorkspaceEntry[], existing: Workspace[], home: string): Promise<WorkspaceEntry[] | Cancel> {
  const added: WorkspaceEntry[] = [];
  for (;;) {
    const taken = () => [...picked, ...added].map((e) => resolve(e.path));
    const raw = await ask.text({
      message: "Folder path",
      placeholder: "~/code/project",
      validate: (v) => {
        if (v.trim() === "") return "type a folder's path (~ is your home folder)";
        const path = resolve(expandHome(v.trim()));
        if (!isDir(path)) return `no folder at ${path}`;
        if (taken().includes(path)) return "that folder is already picked";
        return undefined;
      },
    });
    if (raw === CANCEL) return CANCEL;
    const path = resolve(expandHome(raw.trim()));
    const names = workspacesFor([...picked, ...added], existing).map((w) => w.name);
    const suggested = existing.find((w) => resolve(expandHome(w.path)) === path)?.name ?? nameFor(path, names);
    const name = await ask.text({
      message: `Name for ${tilde(path, home)}`,
      initial: suggested,
      validate: (v) => (v.trim() === "" ? "a name, as the pop-up shows it" : names.includes(v.trim()) ? `${v.trim()} is taken` : undefined),
    });
    if (name === CANCEL) return CANCEL;
    added.push({ path, name: name.trim() });
    const more = await ask.confirm({ message: "Add another folder?", initial: false });
    if (more === CANCEL) return CANCEL;
    if (!more) return added;
  }
}

/** Ends a run that failed: each failure in plain words, one link with the details, the log, and how to go on. */
function finish(ui: Ui, explainAll: () => unknown, exit: number): number {
  ui.line();
  explainAll();
  ui.outro(`Setup didn't finish. Once that's fixed, run ${ui.c.cyan("cleat setup")} again.`);
  return exit;
}

/** Strings padded to the widest one's visible width (colour codes not counted). */
function padded(list: string[]): string[] {
  const w = (s: string) => Bun.stringWidth(stripAnsi(s));
  const max = Math.max(...list.map(w));
  return list.map((s) => s + " ".repeat(max - w(s)));
}

/** A path with the home folder written ~. */
function tilde(path: string, home: string): string {
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

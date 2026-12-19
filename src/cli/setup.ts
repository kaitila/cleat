// `cleat setup`: from a fresh install (bun install -g, or a clone) to a running app (docs/decisions/D0030, D0094).
// On a terminal it asks as little as it can: sign in (when no agent is), which folders, how sessions ask for
// permission, and one "Keep these?" for the keys, start at login and plugins, which Change opens. Then the work.
// A step is one line when it ends, and only a step the person would wonder about has one: saving, linking the command
// and the like are silent until they fail. A failed step says why under its line, and the rest still run.
// Every answer is asked before anything is written; the config is written once, atomically, at the start of the work.
// What it does to the machine (Actions) and how it asks (Ask) are passed in, so tests run the whole flow.
// The install line runs it with --yes: a new config is then marked as a first run, and the shell opens the
// first run, in the notch, for the rest (D0079, D0085). Answered here, on a terminal or with flags, the mark is taken away.
// Run again, --yes goes on from where it stopped, and over a setup that is there it changes none of the person's settings.
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { defaultHotkeys, type ShellOs } from "../../shell/src/os";
import { ConfigError, configPath, dataDirOf, DEFAULT_CONFIG, expandHome, loadConfig, SettingsSchema, type StoredSettings } from "../runner/config";
import { writeSettings } from "../runner/settings";
import { clearFirstRun, isFirstRun, markFirstRun, MAX_SUGGESTIONS, suggestWorkspaces } from "../runner/welcome";
import type { AgentKind, PermissionMode } from "../shared/protocol";
import type { Platform } from "../shell/platform";
import { claudeCommand, codexChecks, commandsFor, firstLine, prerequisites, type Check, type Probes } from "./doctor";
import { CleatError, detailsOf, diskHint, explain, failureLines, plainError, type Failure } from "./errors";
import { acceleratorError, keyWords, makeUi, type Outcome, type Ui } from "./ui";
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
  /** Where Linux blocks the app's sandbox: asks once to allow the one file that makes it (src/shell/sandbox.ts). Refused, startShell says why it can't start. */
  allowSandbox?(ui: Ui): Promise<unknown>;
  /** Starts the runner; returns start's exit code. */
  startRunner(log: (line: string) => void): Promise<number>;
  /** The URL of the runner that answers, for the outro. */
  runnerUrl(): Promise<string | null>;
  /** Starts the shell and waits until it is up; with `prompt` it opens the pop-up (a running shell is handed it). Throws with why when it can't. */
  startShell(prompt: boolean): Promise<void> | void;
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
  { value: "auto", label: "Auto (recommended)", hint: "routine steps run, and it asks you about the rest" },
  { value: "default", label: "Ask for everything", hint: "every step that needs permission waits for your Allow" },
];

const ADD = "\0add";

export interface SetupContext {
  env?: Env;
  probes?: Pick<Probes, "output" | "codex" | "warm" | "claude" | "run">;
  home?: string;
  ui?: Ui;
  /** Whether `cleat` can be typed in a terminal now: commandNote's, from the machine; tests give their own. */
  command?: () => string[];
  /** Called once the config has been read: what it warned about is said then, as lines of the list. */
  noted?: () => void;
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
  /** A step that failed: kept for the link and the log, and said under the step's line. */
  const failed = (f: Failure): Outcome => {
    failures.push(f);
    return { state: "fail", ...failureLines(f, { home }) };
  };
  const pages = (said: boolean, list = failures) => explain(ui, list, { said, layout: platform.layout, dataDir: dataDirOf(env), home });
  // From the install line `cleat` may not be a command in this terminal yet, and running the line again does it all.
  const again = env.CLEAT_INSTALLER ? "run the install line again" : `run ${c.cyan("cleat setup")} again`;

  if (!interactive) {
    const missing = unanswered(options);
    if (missing.length > 0) {
      ui.line(`${ui.mark("fail")} No terminal here to ask on`);
      ui.line(`  Pass --yes to take every default, or answer with ${missing.join(", ")}`);
      return NO_TERMINAL;
    }
  }
  /** Ends the flow at a cancelled prompt: nothing has been written yet. */
  const cancelled = () => {
    ui.outro("Stopped. Nothing was written.");
    return CANCELLED;
  };

  const explainAlone = () => {
    ui.line();
    pages(false);
  };

  // The install line has said who it is already (CLEAT_INSTALLER): its lines and these are one list.
  if (asking) ui.intro(`Set up Cleat${context.version ? `  ${c.dim(context.version)}` : ""}`);
  else if (!env.CLEAT_INSTALLER) {
    ui.line(`${c.bold("Set up Cleat")}${context.version ? `  ${c.dim(context.version)}` : ""}`);
    ui.line();
  }

  // A missing config is not written here (loadConfig would write the default one): nothing is, until every answer is in.
  const path = configPath(env);
  const fresh = !existsSync(path);
  let current: StoredSettings;
  try {
    current = fresh ? SettingsSchema.parse(DEFAULT_CONFIG) : loadConfig(env).settings;
  } catch (e) {
    const hint = diskHint(e);
    const message = e instanceof ConfigError ? `${tilde(path, home)} can't be used: ${e.plain}` : plainError(e, home);
    failures.push({ code: "config-read", message, ...(hint ? { hint } : {}), step: "setup: reading the settings", details: detailsOf(e) });
    explainAlone();
    return 1;
  }

  context.noted?.();

  // The agent: one line, with whether it is signed in.
  let agent: AgentKind = current.agent;
  let found: AgentFound;
  for (;;) {
    found = await findAgent(ui, platform, probes, { agent, choose: fresh, yes: options.yes, app: !platform.unavailable(env) });
    const { missing } = found;
    if (!missing) break;
    failures.length = 0;
    failures.push({ code: "claude-missing", message: `Claude Code: ${missing.detail}`, step: "setup: checking requirements", details: `${missing.name}: ${missing.detail}\nfix: ${missing.fix}` });
    explainAlone();
    if (options.yes || !interactive) return 1;
    const retry = await ask.select({ message: "Once it is fixed", options: [{ value: true, label: "Check again" }, { value: false, label: "Quit" }], initial: true });
    if (retry === CANCEL) return cancelled();
    if (!retry) {
      ui.outro(`Once it is fixed, ${again}`);
      return 1;
    }
    failures.length = 0;
  }
  agent = found.agent;
  if (found.login === "out" && asking) {
    // The login is Claude Code's own (a browser page, or a key): offered here on a terminal, never run without a yes.
    const canAsk = interactive && agent === "claude" && actions.agentLogin;
    const now = canAsk ? await ask.confirm({ message: "Sign in to Claude Code now? It opens a page in your browser", initial: true }) : false;
    if (now === CANCEL) return cancelled();
    const signedIn = now && (await actions.agentLogin!("claude")) === 0 && (await findAgent(ui, platform, probes, { agent, choose: false, yes: false, quiet: true })).login === "in";
    if (signedIn) {
      found.login = "in";
      ui.line(`${ui.mark("ok")} Signed in to Claude Code`);
    } else ui.line(`${ui.mark("warn")} Not signed in yet${c.dim(` · ${agent === "codex" ? "cleat login codex" : "cleat login"} does it later`)}`);
  }

  // Workspaces.
  let entries: WorkspaceEntry[];
  if (options.workspaces) {
    entries = options.workspaces;
  } else {
    const kept = current.workspaces.map((w) => resolve(expandHome(w.path))).filter(isDir);
    const suggested = suggestWorkspaces(home).filter((p) => !kept.includes(p));
    if (options.yes) entries = [];
    else {
      const picked = await ask.multiselect<string>({
        message: "Which folders can sessions run in? Space picks, Enter goes on",
        options: [...kept, ...suggested].map((p) => ({ value: p, label: tilde(p, home), hint: kept.includes(p) ? "there now" : undefined })).concat([{ value: ADD, label: "Add a folder…", hint: "type its path" }]),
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
  // --yes keeps the ones there are as they are, one whose folder is away (an unplugged disk) too.
  let workspaces = options.yes && !options.workspaces ? current.workspaces : workspacesFor(entries, current.workspaces);

  // Permissions: asked by itself, as it decides what runs without the person.
  let permissionMode: PermissionMode = options.permissionMode ?? current.permissionMode;
  if (options.permissionMode === undefined && !options.yes) {
    const mode = await ask.select({ message: "How should sessions ask for permission?", options: PERMISSION_CHOICES, initial: permissionMode });
    if (mode === CANCEL) return cancelled();
    permissionMode = mode;
  }

  // The rest has good defaults: the keys, start at login and plugins are shown, and one question keeps them.
  const defaults = defaultHotkeys(shellOsOf(platform));
  let hotkey = options.hotkey ?? current.shell?.hotkey ?? defaults.hotkey;
  let snipHotkey = options.snipHotkey ?? current.shell?.snipHotkey ?? defaults.snipHotkey;
  let chatHotkey = options.chatHotkey ?? current.shell?.chatHotkey ?? defaults.chatHotkey;
  // --yes leaves start at login as the person has it; new, it is on.
  let startOnLogin = options.login ?? (options.yes ? (current.shell?.startOnLogin ?? true) : true);
  const offers = await pluginOffers(fresh ? {} : loadConfig(env).plugins);
  let pluginsOn = options.plugins ?? offers.filter((o) => o.on).map((o) => o.id);
  if (options.plugins) for (const id of unknownPlugins(offers, options.plugins)) ui.line(`${ui.mark("warn")} No built-in plugin is called ${id}`);
  const asks = !options.yes && (options.hotkey === undefined || options.snipHotkey === undefined);
  let change = false;
  if (asks) {
    if (!fresh && current.shell) startOnLogin = options.login ?? current.shell.startOnLogin;
    ui.line();
    for (const l of hotkeyLines(ui, hotkey, snipHotkey, chatHotkey)) ui.line(l);
    ui.line(c.dim(startOnLogin ? "Cleat starts when you log in" : "Cleat doesn't start when you log in"));
    const keep = await ask.select({ message: "Keep these?", options: [{ value: true, label: "Keep them" }, { value: false, label: "Change", hint: "the keys, start at login, plugins" }], initial: true });
    if (keep === CANCEL) return cancelled();
    change = !keep;
  }
  if (change && workspaces.length > 1 && !options.workspaces) {
    const first = await ask.select({ message: "Which one does the pop-up pick first?", options: workspaces.map((w) => ({ value: w.name, label: w.name, hint: tilde(w.path, home) })), initial: workspaces[0]!.name });
    if (first === CANCEL) return cancelled();
    workspaces = [...workspaces.filter((w) => w.name === first), ...workspaces.filter((w) => w.name !== first)];
  }

  if (change) {
    const validate = (v: string) => acceleratorError(v) ?? undefined;
    if (options.hotkey === undefined) {
      const h = await ask.text({ message: "The keys for a new task, such as Control+Alt+Space", initial: hotkey, validate });
      if (h === CANCEL) return cancelled();
      hotkey = h.trim();
    }
    if (options.snipHotkey === undefined) {
      const k = await ask.text({ message: "The keys to snip part of the screen", initial: snipHotkey, validate: (v) => validate(v) ?? (v.trim().toLowerCase() === hotkey.toLowerCase() ? "a new task has these keys already" : undefined) });
      if (k === CANCEL) return cancelled();
      snipHotkey = k.trim();
    }
    if (options.chatHotkey === undefined) {
      const taken = (v: string) => (v.trim().toLowerCase() === hotkey.toLowerCase() ? "a new task has these keys already" : v.trim().toLowerCase() === snipHotkey.toLowerCase() ? "the snip has these keys already" : undefined);
      const t = await ask.text({ message: "The keys for the chat in the notch", initial: chatHotkey, validate: (v) => validate(v) ?? taken(v) });
      if (t === CANCEL) return cancelled();
      chatHotkey = t.trim();
    }
    if (options.login === undefined) {
      const on = await ask.confirm({ message: "Start Cleat when you log in?", initial: startOnLogin });
      if (on === CANCEL) return cancelled();
      startOnLogin = on;
    }
    // Plugins (D0091): tabs for the notch. Under --yes the first run in the island offers them.
    if (!options.plugins && offers.length) {
      const picked = await ask.multiselect<string>({ message: "Which plugins get a tab in the notch? Space picks, Enter goes on", options: pluginChoices(offers), initial: pluginsOn });
      if (picked === CANCEL) return cancelled();
      pluginsOn = picked;
    }
  }

  // The work: every answer is in, so the config is written first, at once.
  if (asking) ui.line();
  let kept = false;

  const settings: StoredSettings = { ...current, agent, permissionMode, workspaces, shell: { ...current.shell, hotkey, snipHotkey, chatHotkey, dock: current.shell?.dock ?? true, startOnLogin } };
  // A new config taken with --yes (the install line) is finished in the island (D0085), also when an earlier run of the
  // line stopped after it was written; answers given here are the person's already (D0079).
  const welcome = options.yes && (fresh || isFirstRun(dataDirOf(env)));
  const written = await ui.task(
    "Saving your settings",
    async () => {
      mkdirSync(dirname(path), { recursive: true });
      // The mark first: a stop between the two must not leave a config that looks finished.
      if (welcome) markFirstRun(dataDirOf(env));
      writeSettings(path, settings);
      writePlugins(path, offers, pluginsOn);
      if (!options.yes) clearFirstRun(dataDirOf(env));
      return true;
    },
    () => null,
    (e) => {
      const why = plainError(e, home);
      return failed({ code: "config-write", message: why.includes("(") ? why : `${why} (${tilde(path, home)})`, step: "setup: saving the settings", details: `${path}\n${detailsOf(e)}` });
    },
  );
  const stopHere = () => {
    ui.line();
    pages(true);
    ui.outro(`Setup didn't finish. Once that's fixed, ${again}: it goes on from here.`);
    if (env.CLEAT_INSTALLER) ui.line();
    return 1;
  };
  if (written === undefined) return stopHere();

  const linkLines: string[] = [];
  await ui.task(
    "Linking the cleat command",
    async () => actions.link(options.linkDir, (l) => void linkLines.push(l)),
    (code) => (code === 0 ? null : failed({ code: "link-failed", message: linkLines.at(-1) ?? `link exited with code ${code}`, step: "setup: linking the command", details: linkLines.join("\n") })),
    (e) => failed({ code: "link-failed", message: plainError(e, home), step: "setup: linking the command", details: [...linkLines, detailsOf(e)].join("\n") }),
  );

  const unavailable = platform.unavailable(env);
  let shellReady = false;
  if (!unavailable) {
    const shellLines: string[] = [];
    const done = await ui.task(
      "Getting the app",
      async (update) => {
        await actions.installShell((l) => {
          shellLines.push(l);
          update(shellProgress(l));
        });
        return true;
      },
      () => ({ state: "ok", text: "App installed" }),
      (e) => failed({ code: "shell-install", message: plainError(e, home), ...(diskHint(e) ? { hint: diskHint(e) } : {}), step: "setup: installing the app", details: [...shellLines, detailsOf(e)].join("\n") }),
    );
    shellReady = done === true;
    if (shellReady) await actions.allowSandbox?.(ui);
  }

  // The runner, the app and start at login: to the person, one thing starting.
  const runnerLines: string[] = [];
  let at: "runner-start" | "shell-start" = "runner-start";
  let loginNow: boolean | null = null;
  const started = await ui.task(
    "Casting off…",
    async () => {
      const code = await actions.startRunner((l) => void runnerLines.push(...l.split("\n")));
      if (code !== 0 && code !== KEPT) {
        const { message, hint } = runnerProblem(runnerLines, code, tilde(path, home));
        throw new CleatError("runner-start", message, runnerLines.join("\n"), hint);
      }
      kept = code === KEPT;
      if (!shellReady) return true;
      at = "shell-start";
      // --yes opens no pop-up: the first run opens, or nobody is there.
      await actions.startShell(!options.yes);
      loginNow = await actions.login(startOnLogin).catch(() => null);
      return true;
    },
    () => {
      if (kept) return { state: "warn", text: `Cleat runs, on the version from before${c.dim(" · a session is busy: cleat restart when it's done")}` };
      if (unavailable) return { state: "ok", text: `Cleat started, without its app${c.dim(` · ${platform.layout === "linux" ? "there is no display here" : unavailable}`)}` };
      // The app's own failure is said above.
      if (!shellReady) return null;
      if (loginNow !== startOnLogin) return { state: "warn", text: `Cleat started${c.dim(` · ${startOnLogin ? "it won't start by itself when you log in" : "it still starts when you log in"}: Settings changes that`)}` };
      return { state: "ok", text: `Cleat started${startOnLogin ? `${c.dim(" · it also starts when you log in")}` : ""}` };
    },
    (e) => {
      const known = e instanceof CleatError ? e : null;
      return failed({ code: at, message: plainError(e, home), ...(known?.hint ? { hint: known.hint } : {}), ...(known?.run ? { run: known.run } : {}), step: at === "runner-start" ? "setup: starting the runner" : "setup: starting the app", details: known?.details ?? [...runnerLines, detailsOf(e)].join("\n") });
    },
  );

  if (failures.length > 0 || !started) return stopHere();

  const url = await actions.runnerUrl().catch(() => null);
  const keys = c.bold(keyWords(hotkey));
  const signIn = found.login === "in" ? "" : "sign in, ";
  // Over ssh, "this machine's browser" is none: the way in is a tunnel, with the address this session came to.
  const server = welcome && !shellReady && url && env.SSH_CONNECTION?.split(" ")[2];
  const tunnel = server ? `  ssh -L ${new URL(url).port}:127.0.0.1:${new URL(url).port} ${env.USER ? `${env.USER}@` : ""}${server}` : null;
  const next = welcome
    ? shellReady
      ? `It's open at the top of your screen. The rest is there: ${signIn}pick your folders, and hand it a task.`
      : tunnel
        ? `To finish, run this on your own computer, then open ${c.cyan(`${url}/welcome`)} in its browser:`
        : `Open ${c.cyan(url ? `${url}/welcome` : "the address cleat status prints")} in a browser on this machine to finish.`
    : !shellReady
      ? `The chat is at ${c.cyan(url ?? "the address cleat status prints")}`
      : options.yes
        ? `Your settings are as they were. ${keys} starts a task.`
        : `The pop-up is open: type a task and press Enter. ${keys} opens it again, from anywhere.`;
  const accounts = welcome ? null : accountsLine(offers, pluginsOn, !unavailable, url);
  const command = context.command?.() ?? [];
  const summary = [c.bold("Cleat is ready"), next, ...(tunnel ? [tunnel] : []), ...(accounts ? [accounts] : []), ...(command.length ? ["", ...command] : [])];
  if (asking) ui.outro(summary.join("\n"));
  else {
    ui.line();
    for (const l of summary) ui.line(l);
    if (env.CLEAT_INSTALLER) ui.line();
  }
  return kept ? KEPT : 0;
}

/** The three hotkeys, each with what it does. */
function hotkeyLines(ui: Ui, hotkey: string, snipHotkey: string, chatHotkey: string): string[] {
  const keys = [hotkey, snipHotkey, chatHotkey].map(keyWords);
  const wide = Math.max(...keys.map((k) => k.length));
  return keys.map((k, i) => `${k.padEnd(wide)}  ${ui.c.dim(["a new task, from anywhere", "snip part of the screen", "the chat in the notch"][i]!)}`);
}

/** What the app's install logs, as the line a person watches: how much is here. The rest is for the log. */
export function shellProgress(line: string): string {
  return /(\d+ of \d+ MB)/.exec(line)?.[1] ?? (line.startsWith("unpacking") ? "unpacking" : "");
}

/** Why the runner didn't start, from what start logged: a port that is taken is the usual one. */
export function runnerProblem(lines: string[], code: number, config: string): { message: string; hint?: string } {
  const port = /port (\d+) in use|EADDRINUSE\D*(\d+)?/.exec(lines.join("\n"));
  if (port) return { message: `another program is using port ${port[1] ?? port[2] ?? "it needs"}`, hint: `Quit that program, or set another "port" in ${config}.` };
  // Its first line names the log, which the failure does already.
  return { message: lines[0]?.replace(/\. The end of .*$/, "") || `start ended with code ${code}` };
}

/**
 * How to get the `cleat` command, when the terminal setup runs in doesn't have it: nothing when it does, else a new
 * terminal, or the line for the shell's profile when nothing there names bun's folder. `env.CLEAT_USER_PATH`
 * is the PATH the install script was given (its own has bun's folder added).
 */
export function commandNote(env: Env, home: string, which: (cmd: string, path: string) => string | null = (cmd, PATH) => Bun.which(cmd, { PATH })): string[] {
  if (env.CLEAT_USER_PATH === undefined || which("cleat", env.CLEAT_USER_PATH)) return [];
  const bin = join(env.BUN_INSTALL ?? join(home, ".bun"), "bin");
  const shell = basename(env.SHELL ?? "");
  const files = shell === "zsh" ? [join(env.ZDOTDIR ?? home, ".zshrc")] : shell === "fish" ? [join(home, ".config", "fish", "config.fish")] : shell === "bash" ? [".bashrc", ".bash_profile"].map((n) => join(home, n)) : [];
  const named = files.some((file) => {
    try {
      return /BUN_INSTALL|\.bun\/bin/.test(readFileSync(file, "utf8"));
    } catch {
      return false;
    }
  });
  if (named) return ["In a new terminal, cleat doctor checks everything."];
  const dir = tilde(bin, home).replace(/^~/, "$HOME");
  const file = files[0] ? tilde(files[0], home) : "your shell's profile";
  return [`The app doesn't need it, but to type cleat in a terminal, add this to ${file}:`, shell === "fish" ? `  fish_add_path "${dir}"` : `  export PATH="${dir}:$PATH"`];
}

interface AgentFound {
  /** The agent sessions run on. */
  agent: AgentKind;
  login: "in" | "out" | "unknown";
  /** A check that stops setup. */
  missing?: Check;
}

/**
 * The agent, under one spinner: a line with its version and whether it is signed in; nothing when it is missing (the
 * caller explains it) or `quiet` (a check again after signing in). Codex is looked at only when Claude Code is signed
 * out, or the config names it: on a new config (`choose`) a person signed in to Codex alone gets Codex.
 */
async function findAgent(ui: Ui, platform: Platform, probes: NonNullable<SetupContext["probes"]>, o: { agent: AgentKind; choose: boolean; yes: boolean; app?: boolean; quiet?: boolean }): Promise<AgentFound> {
  const claude = claudeCommand(probes);
  const spinner = ui.spin("Checking Claude Code");
  await probes.warm?.(["Claude Code", "Claude Code sign-in"].flatMap((n) => commandsFor(n, null, claude)));
  const list = prerequisites(platform, probes);
  const missing = list.find((ch) => BLOCKING.includes(ch.name) && !ch.ok);
  if (missing) {
    spinner.clear();
    return { agent: o.agent, login: "unknown", missing };
  }
  const stateOf = (ch: Check | undefined): AgentFound["login"] => (!ch || ch.ok ? "in" : ch.detail.startsWith("couldn't check") ? "unknown" : "out");
  const version = (ch: Check | undefined) => /\d+\.\d+\.\d+/.exec(ch?.detail ?? "")?.[0];
  let agent: AgentKind = "claude";
  let name = ["Claude Code", version(list.find((ch) => ch.name === "Claude Code"))].filter(Boolean).join(" ");
  let login = stateOf(list.find((ch) => ch.name === "Claude Code sign-in"));
  const codex = o.agent === "codex" || (o.choose && login === "out") ? probes.codex() : null;
  if (codex) {
    await probes.warm?.(["Codex", "Codex sign-in"].flatMap((n) => commandsFor(n, codex)));
    const checks = codexChecks(probes, platform);
    const there = checks.find((ch) => ch.name === "Codex");
    const theirs = checks.find((ch) => ch.name === "Codex sign-in");
    if (there?.ok && theirs && (o.agent === "codex" || theirs.ok)) {
      agent = "codex";
      name = ["Codex", version(there)].filter(Boolean).join(" ");
      login = stateOf(theirs);
    }
  }
  if (o.quiet) spinner.clear();
  else if (login === "in") spinner.end("ok", `${name}, signed in`);
  else if (login === "unknown") spinner.end("warn", `${name}${ui.c.dim(" · couldn't check the sign-in: cleat doctor says why")}`);
  // With --yes the app asks: the first run has Sign in as its first step, and the notch opens on it while signed out (D0085).
  else spinner.end("ok", `${name}${o.yes ? `${ui.c.dim(o.app ? " · you sign in from the notch" : " · you sign in on Cleat's page")}` : ""}`);
  return { agent, login };
}

/** "Add a folder…": a path, checked to be a folder, then its name; again until the person says no more. */
async function addFolders(ask: Ask, picked: WorkspaceEntry[], existing: Workspace[], home: string): Promise<WorkspaceEntry[] | Cancel> {
  const added: WorkspaceEntry[] = [];
  for (;;) {
    const taken = () => [...picked, ...added].map((e) => resolve(e.path));
    const raw = await ask.text({
      message: "The folder's path",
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
      message: `What to call ${tilde(path, home)}`,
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

/** A path with the home folder written ~. */
function tilde(path: string, home: string): string {
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

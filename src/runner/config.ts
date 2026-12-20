// The config file and the folders the runner uses. Read configuration only through this file.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { AGENTS, DEFAULT_PORT, type AgentKind, type NotchSides, type PermissionMode, type Settings, type Workspace } from "../shared/protocol";
import { runnerFolders } from "./legacy";
import { markFirstRun } from "./welcome";

/** Only these two: every other SDK mode (the ones that allow calls without the classifier or the person) is refused when the config is read. */
const Mode = z.enum(["auto", "default"]);

export const DEFAULT_PERMISSION_MODE: PermissionMode = "auto";

const Agent = z.enum(AGENTS as [AgentKind, ...AgentKind[]]);

export const DEFAULT_AGENT: AgentKind = "claude";

/** A plugin's id: its folder's name (D0057). */
export const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** What each side of the notch opens until the person says otherwise (D0060): the sessions. */
export const DEFAULT_SIDES: NotchSides = { left: "sessions", right: "sessions", below: "sessions" };
const Side = z.string().regex(PLUGIN_ID, 'a side opens "sessions" or a plugin, by its id');

/**
 * The settings in the config file: what loadConfig reads and PUT /api/settings validates (settings.ts).
 * Keys it doesn't know are dropped by the parse but kept in the file when the runner writes it.
 */
export const SettingsSchema = z.object({
  theme: z.enum(["system", "light", "dark"]).default("system"),
  permissionMode: Mode.default(DEFAULT_PERMISSION_MODE),
  agent: Agent.default(DEFAULT_AGENT),
  workspaces: z.array(z.object({ name: z.string().min(1), path: z.string().min(1), permissionMode: Mode.optional(), agent: Agent.nullish().transform((a) => a ?? undefined) })),
  shell: z
    .object({ hotkey: z.string().min(1), snipHotkey: z.string().min(1), chatHotkey: z.string().min(1).optional(), dock: z.boolean(), chatStaysOpen: z.boolean().optional(), startOnLogin: z.boolean() })
    .nullable()
    .default(null),
  notchSides: z.object({ left: Side, right: Side, below: Side }).default(DEFAULT_SIDES),
});

/** One plugin's settings in the config file's `plugins`: on or off, its hotkey (null: none), its own options. */
const PluginSetting = z.object({
  enabled: z.boolean().optional(),
  hotkey: z.string().min(1).nullable().optional(),
  options: z.record(z.string(), z.unknown()).optional(),
});
export type PluginSetting = z.infer<typeof PluginSetting>;
export const PluginSettingsSchema = z.record(z.string().regex(PLUGIN_ID, "a plugin id is lowercase letters, digits and dashes"), PluginSetting);
export type PluginSettings = z.infer<typeof PluginSettingsSchema>;

/**
 * The config file's `plugins`: each entry that is valid. One that isn't (a bad id, a hotkey that is
 * not a string) is left out and `say` is told why: a typo there never keeps the runner from starting.
 */
export function pluginSettingsOf(value: unknown, say: (why: string) => void = () => {}): PluginSettings {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    say("must be an object of plugin ids; left out");
    return {};
  }
  const out: PluginSettings = {};
  for (const [id, entry] of Object.entries(value)) {
    const one = PluginSettingsSchema.safeParse({ [id]: entry });
    if (one.success) Object.assign(out, one.data);
    else say(`"${id}" left out: ${z.prettifyError(one.error)}`);
  }
  return out;
}

/** A config file that can't be used: `plain` says why in words for a person, without the path. */
export class ConfigError extends Error {
  constructor(message: string, readonly plain: string) {
    super(message);
  }
}

let warn = (line: string): void => console.error(line);
const warned = new Set<string>();
/** Where a config's small mistakes are said (a command's own list, src/cli.ts), instead of on stderr. Each is said once. */
export function onConfigWarning(say: (line: string) => void): void {
  warn = say;
}
function warnOnce(line: string): void {
  if (warned.has(line)) return;
  warned.add(line);
  warn(line);
}

/** The settings without the port, as stored in Config and written by the runner. */
export type StoredSettings = Omit<Settings, "port" | "agent" | "notchSides"> & { agent: AgentKind; notchSides: NotchSides };

const ConfigFile = SettingsSchema.extend({
  // In the file a side that is missing or not one opens the sessions: a typo there never keeps the
  // runner from starting. PUT /api/settings refuses it instead.
  notchSides: z.object({ left: Side.catch("sessions"), right: Side.catch("sessions"), below: Side.catch("sessions") }).catch(DEFAULT_SIDES),
  port: z.number().int().min(0).max(65535).default(DEFAULT_PORT),
});

export interface Config {
  port: number;
  workspaces: Workspace[];
  /** The permission mode sessions ask for: config `permissionMode`, "auto" when left out. */
  permissionMode: PermissionMode;
  /** Workspaces whose own `permissionMode` overrides the top-level one, by name. */
  workspaceModes: Record<string, PermissionMode>;
  /** The agent new sessions run on: config `agent`, "claude" when left out. */
  agent: AgentKind;
  /** Workspaces whose own `agent` overrides the top-level one, by name. */
  workspaceAgents: Record<string, AgentKind>;
  /** The settings as the file has them (paths as written). PUT /api/settings replaces them through applySettings. */
  settings: StoredSettings;
  dataDir: string;
  configPath: string;
  /** The config file's `plugins`, by id ({} when left out). Changed by PUT /api/plugins/:id. */
  plugins: PluginSettings;
  /** The person's own plugins: plugins/ beside the config file. */
  pluginsDir: string;
  /** CLEAT_FAKE_AGENT=1: sessions run against the scripted fake (agent-fake.ts), not Claude Code. */
  fakeAgent: boolean;
  /** CLEAT_BUILD_ID: the build id the runner reports and `start` expects, instead of the hash of the code (tests only). */
  buildId: string | null;
  /** CLEAT_LOGIN_SESSION: the macOS login session the runner reports and `start` compares, instead of `id -A`'s (tests only, D0073). */
  loginSession: string | null;
}

export const DEFAULT_CONFIG = {
  port: DEFAULT_PORT,
  // None: the first run, `cleat setup` and the Settings window ask for them.
  workspaces: [] as { name: string; path: string }[],
};

/** The permission mode a session in this workspace asks for: the workspace's own, else the top-level one. */
export function permissionModeFor(config: Pick<Config, "permissionMode" | "workspaceModes">, workspace: string): PermissionMode {
  return Object.hasOwn(config.workspaceModes, workspace) ? config.workspaceModes[workspace]! : config.permissionMode;
}

/** The agent a new session in this workspace runs on: the workspace's own, else the top-level one. */
export function agentFor(config: Pick<Config, "agent" | "workspaceAgents">, workspace: string): AgentKind {
  return Object.hasOwn(config.workspaceAgents, workspace) ? config.workspaceAgents[workspace]! : config.agent;
}

export function expandHome(path: string): string {
  if (path === "~") return homedir();
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

export function configPath(env: Record<string, string | undefined> = process.env): string {
  // The default folder is ~/.config/cleat, moved there once from its old name (legacy.ts).
  return resolve(expandHome(env.CLEAT_CONFIG ?? join(runnerFolders(env).config, "config.json")));
}

/** The index of the first workspace whose name an earlier one has, or null. */
export function duplicateWorkspace(workspaces: { name: string }[]): number | null {
  const names = new Set<string>();
  for (const [i, w] of workspaces.entries()) {
    if (names.has(w.name)) return i;
    names.add(w.name);
  }
  return null;
}

/**
 * Puts new settings into a running config. The workspaces array is changed in place, since the
 * transcript sync holds it; the next turn of any session asks for the new permission mode.
 */
export function applySettings(
  config: Pick<Config, "workspaces" | "permissionMode" | "workspaceModes" | "agent" | "workspaceAgents" | "settings">,
  settings: StoredSettings,
): void {
  config.settings = settings;
  config.permissionMode = settings.permissionMode;
  config.workspaceModes = Object.fromEntries(settings.workspaces.flatMap((w) => (w.permissionMode ? [[w.name, w.permissionMode]] : [])));
  config.agent = settings.agent;
  config.workspaceAgents = Object.fromEntries(settings.workspaces.flatMap((w) => (w.agent ? [[w.name, w.agent]] : [])));
  config.workspaces.splice(
    0,
    config.workspaces.length,
    ...settings.workspaces.map((w) => {
      const p = resolve(expandHome(w.path));
      return { name: w.name, path: p, exists: existsSync(p) };
    }),
  );
}

/** The runner's data folder: CLEAT_DATA_DIR, else ~/.local/share/cleat (moved there once from its old name, legacy.ts). */
export function dataDirOf(env: Record<string, string | undefined> = process.env): string {
  return resolve(expandHome(env.CLEAT_DATA_DIR ?? runnerFolders(env).data));
}

/**
 * Reads the config file, writing the default one first if there is none. A config written here is new:
 * the first run's mark goes beside the data, so the dock opens into the first run (welcome.ts, D0079).
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const path = configPath(env);
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(DEFAULT_CONFIG, null, 2) + "\n");
    markFirstRun(dataDirOf(env));
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    throw new ConfigError(`${path} is not valid JSON: ${e.message}`, "it isn't valid JSON, so a comma, quote or bracket is probably missing");
  }
  const parsed = ConfigFile.safeParse(raw);
  if (!parsed.success) {
    const at = parsed.error.issues[0]?.path.map(String) ?? [];
    throw new ConfigError(`${path}: ${z.prettifyError(parsed.error)}`, at.length ? `its "${at.join(".")}" isn't something Cleat can use` : "it isn't a list of settings");
  }
  const twice = duplicateWorkspace(parsed.data.workspaces);
  if (twice !== null) {
    const name = parsed.data.workspaces[twice]!.name;
    throw new ConfigError(`${path}: workspace "${name}" is listed twice`, `two of its workspaces are called "${name}"`);
  }
  const dataDir = dataDirOf(env);
  mkdirSync(dataDir, { recursive: true });
  // Tasks, replies and pictures are in it: for the person only, also in a folder made before this was so.
  try {
    chmodSync(dataDir, 0o700);
  } catch (e) {
    warnOnce(`${dataDir}: other users of this computer may be able to read it: ${(e as Error).message}`);
  }
  const plugins = { data: pluginSettingsOf((raw as { plugins?: unknown }).plugins, (why) => warnOnce(`${path}: plugins: ${why}`)) };
  const { port, ...settings } = parsed.data;
  const config: Config = {
    port: env.CLEAT_PORT !== undefined ? Number(env.CLEAT_PORT) : port,
    workspaces: [],
    permissionMode: settings.permissionMode,
    workspaceModes: {},
    agent: settings.agent,
    workspaceAgents: {},
    settings,
    dataDir,
    configPath: path,
    plugins: plugins.data,
    pluginsDir: join(dirname(path), "plugins"),
    fakeAgent: env.CLEAT_FAKE_AGENT === "1",
    buildId: env.CLEAT_BUILD_ID || null,
    loginSession: env.CLEAT_LOGIN_SESSION || null,
  };
  applySettings(config, settings);
  return config;
}

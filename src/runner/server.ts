// The runner's HTTP and WebSocket server. Routes are added in handle().
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, normalize } from "node:path";
import {
  AGENTS,
  HOST,
  NO_LOGIN,
  NO_MAC_SHELL,
  NOT_RUNNING,
  OPEN_IN_TERMINAL,
  STILL_AT_WORK,
  type AgentKind,
  type AgentsResponse,
  type ClipboardCapture,
  type CommandsResponse,
  type DeletedResponse,
  type ErrorResponse,
  type EventsResponse,
  type GoogleAccountsResponse,
  type GoogleRemoveResponse,
  type HealthResponse,
  type LastWorkspaceResponse,
  type LoginResponse,
  type LoginTarget,
  type ImageReadResponse,
  type ImageUploadResponse,
  type NotificationsResponse,
  type PlatformResponse,
  type PluginDetailsResponse,
  type PluginSearchResponse,
  type PluginsResponse,
  type SentResponse,
  type ServerMessage,
  type SessionMeta,
  type SessionResponse,
  type SessionsResponse,
  type Settings,
  type SettingsErrorResponse,
  type UpdateInfo,
  type WelcomeResponse,
  type WorkspacesResponse,
} from "../shared/protocol";
import { cutOffByRestart } from "../shared/at-work";
import { driverFor, type AgentDriver } from "./agent";
import { fakeStatus, machineStatus, type AgentStatusSource } from "./agent-status";
import { buildId } from "./build";
import { loginSession } from "./login-session";
import { Clipboard, defaultImageRule, type ImageRule, NOT_AN_IMAGE, imagePathOf } from "./clipboard";
import { Commands } from "./commands";
import { BAD_IMAGES, IMAGE_NAME, imagesFolder, imagesOf, keep, savePasted } from "./images";
import { DELETING, Manage, fakeOps, sdkOps, type Refused, type TranscriptOps } from "./manage";
import { claudeHolders, noHolders, type Holder, type Holders } from "./held";
import { Naming } from "./naming";
import { Pictures } from "./pictures";
import { agentFor, applySettings, DEFAULT_AGENT, permissionModeFor, type Config } from "./config";
import { GoogleAccounts, scopeName, type Fetch } from "./google-accounts";
import { agentLogin, fakeAgentLogin, Logins, type AgentLogin } from "./logins";
import { Notifications } from "./notifications";
import { claudePluginAgent, fakePluginAgent, type PluginAgent } from "./plugin-agent";
import { BUILT_IN_DIR, MAX_KEY, MAX_QUERY, Plugins } from "./plugins";
import { layoutOrNull, parseReport, ShellState } from "./platform";
import { BUSY, NO_APPROVAL, Sessions, busy } from "./sessions";
import { settingsOf, validateSettings, writePluginSetting, writeSettings } from "./settings";
import { Store } from "./store";
import { TurnProcesses } from "./turn-processes";
import { Sync, noThreads, noTranscripts, type SyncOptions } from "./sync";
import { Updates, VERSION, type UpdatesOptions } from "./updates";
import { clearFirstRun, isFirstRun, suggestWorkspaces, welcomeOf } from "./welcome";

const WEB_DIR = join(import.meta.dir, "..", "web");

export interface Runner {
  port: number;
  url: string;
  plugins: Plugins;
  /** Resolves once the plugins have been loaded the first time. */
  pluginsLoaded: Promise<void>;
  stop(): Promise<void>;
}

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export function fail(status: number, error: string): Response {
  return json({ error } satisfies ErrorResponse, status);
}

/**
 * Why a request is refused, or null. The port is local, but any web page can send requests to it,
 * so the Host and Origin must be the runner's own (docs/protocol.md, "Guarding the port").
 */
export function refusal(req: Request, port: number): string | null {
  const allowed = [`${HOST}:${port}`, `localhost:${port}`];
  const host = req.headers.get("host");
  if (!host || !allowed.includes(host)) return "host not allowed";
  const origin = req.headers.get("origin");
  if (origin !== null && !allowed.some((h) => origin === `http://${h}`)) return "origin not allowed";
  if ((req.method === "POST" || req.method === "PUT") && !(req.headers.get("content-type") ?? "").startsWith("application/json")) {
    return "content-type must be application/json";
  }
  return null;
}

/**
 * On every page and asset. A GET to show a page in a frame carries no Origin, so refusal() can't stop another
 * site from framing the chat and steering a click onto Allow: these tell the browser not to draw it there. The
 * dock's own chat frame is the same origin.
 */
const PAGE_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "frame-ancestors 'self'",
  "x-frame-options": "SAMEORIGIN",
  "x-content-type-options": "nosniff",
};

async function page(file: string): Promise<Response> {
  const f = Bun.file(join(WEB_DIR, file));
  return (await f.exists()) ? new Response(f, { headers: PAGE_HEADERS }) : fail(404, "not found");
}

interface App {
  config: Config;
  /** What a picture in a task shows (pictures.ts, D0131); null with the fake agent. */
  pictures: Pictures | null;
  store: Store;
  sessions: Sessions;
  /** Each folder's slash commands (commands.ts, D0087). */
  commands: Commands;
  clipboard: Clipboard;
  notifications: Notifications;
  sync: Sync;
  manage: Manage;
  /** Who else has a Claude Code conversation open (held.ts, D0109). */
  holders: Holders;
  /** The build id of the code this process loaded, taken once at its start (build.ts). */
  build: string;
  /** The macOS login session this process runs in, taken once at its start (login-session.ts, D0073); null elsewhere. */
  loginSession: string | null;
  /** Which image paths are taken: under the Windows drives' mounts (/mnt), or in the shell's temp folder on macOS and Linux. */
  mounts: ImageRule;
  /** The shell's side for GET /api/platform: its sockets and its last report. */
  shell: ShellState;
  /** The plugins: the tabs in the notch (plugins.ts, D0057). */
  plugins: Plugins;
  /** The linked Google accounts the plugins use (google-accounts.ts, D0081). */
  google: GoogleAccounts;
  /** GET /api/agents: each agent's doctor status (agent-status.ts). */
  agentStatus: AgentStatusSource;
  /** The sign-ins the runner runs (logins.ts, D0077). */
  logins: Logins;
  /** New versions of Cleat (updates.ts, D0098). */
  updates: Updates;
  /** Where GET /api/welcome looks for folders to suggest (D0079): the home folder, a temporary one in tests. */
  welcomeHome: string;
  /** The port the server listens on (config.port may be 0 in tests). */
  port(): number;
  send(message: ServerMessage): void;
  /** Sends to the shell's sockets only (/ws?client=shell). */
  sendShell(message: ServerMessage): void;
}

/** What a WebSocket carries: whether it connected as the shell. */
interface SocketData {
  shell: boolean;
}

/** The request's JSON body as an object, or null when it isn't one. */
async function body(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await req.json();
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The request's imagePath as the path Claude reads (a copy the runner keeps, images.ts keep), undefined without one, or null when it is refused. */
function imageOf(b: Record<string, unknown>, app: App): string | undefined | null {
  if (b.imagePath === undefined) return undefined;
  const path = imagePathOf(b.imagePath, app.mounts);
  return path === null ? null : keep(path, app.config.dataDir);
}

async function startSession(req: Request, app: App): Promise<Response> {
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  if (typeof b.workspace !== "string" || !b.workspace) return fail(400, "workspace is missing");
  if (typeof b.prompt !== "string" || !b.prompt.trim()) return fail(400, "prompt is empty");
  const workspace = app.config.workspaces.find((w) => w.name === b.workspace);
  if (!workspace) return fail(400, `unknown workspace "${b.workspace}"`);
  if (!existsSync(workspace.path)) return fail(400, `the folder of workspace "${workspace.name}" is missing: ${workspace.path}`);
  if (b.agent !== undefined && !AGENTS.includes(b.agent as AgentKind)) return fail(400, `agent must be one of ${AGENTS.join(", ")}`);
  const imagePath = imageOf(b, app);
  if (imagePath === null) return fail(400, NOT_AN_IMAGE);
  const images = imagesOf(b.images, app.config.dataDir, app.mounts);
  if (images === null) return fail(400, BAD_IMAGES);
  const agent = (b.agent as AgentKind | undefined) ?? agentFor(app.config, workspace.name);
  return json({ session: app.sessions.start(workspace, b.prompt, imagePath, agent, images) } satisfies SessionResponse, 201);
}

/** POST /api/images: saves a pasted picture (D0056). */
async function postImage(req: Request, app: App): Promise<Response> {
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  const saved = savePasted(app.config.dataDir, b.data);
  if ("error" in saved) return fail(400, saved.error);
  return json(saved satisfies ImageUploadResponse, 201);
}

/** POST /api/images/read: what a pasted picture or a snip shows, in a few words (D0131). */
async function readImage(req: Request, app: App): Promise<Response> {
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  const path = imagePathOf(b.imagePath, { kind: "folder", folder: imagesFolder(app.config.dataDir) }) ?? imagePathOf(b.imagePath, app.mounts);
  if (path === null) return fail(400, NOT_AN_IMAGE);
  return json({ about: app.pictures ? await app.pictures.read(path) : "" } satisfies ImageReadResponse);
}

/** GET /api/images/<uuid>.png: a pasted picture, for the chat's thumbnails. */
function getImage(name: string, app: App): Response {
  if (!IMAGE_NAME.test(name)) return fail(404, "not found");
  const path = join(imagesFolder(app.config.dataDir), name);
  if (!existsSync(path)) return fail(404, "not found");
  return new Response(Bun.file(path), { headers: { "content-type": "image/png", "cache-control": "no-store" } });
}

/** Who else has the session's Claude Code conversation open, when the runner runs no turn of it itself. */
async function holderOf(app: App, id: string): Promise<Holder | null> {
  const session = app.store.get(id);
  if (!session?.claudeSessionId || (session.agent ?? "claude") !== "claude" || app.sessions.isRunning(id)) return null;
  return app.holders.of(session.claudeSessionId);
}

async function reply(req: Request, app: App, id: string): Promise<Response> {
  if (!app.store.get(id)) return fail(404, "no such session");
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  if (typeof b.prompt !== "string" || !b.prompt.trim()) return fail(400, "prompt is empty");
  const imagePath = imageOf(b, app);
  if (imagePath === null) return fail(400, NOT_AN_IMAGE);
  const images = imagesOf(b.images, app.config.dataDir, app.mounts);
  if (images === null) return fail(400, BAD_IMAGES);
  if (app.manage.moving.has(id)) return fail(409, BUSY);
  if (b.force !== undefined && typeof b.force !== "boolean") return fail(400, "force must be true or false");
  // The runner's own turn runs: the reply is queued for it, and its agent takes it up mid-turn (D0117).
  if (!app.manage.deleting.has(id)) {
    const queued = app.sessions.queue(id, b.prompt, imagePath, images);
    if (queued) return json({ session: queued } satisfies SessionResponse, 202);
  }
  // A turn adopted from the runner before this one still runs in its own process (D0126): a reply would
  // start a second Claude Code on the same conversation. With force, that process is ended first.
  if (app.sync.adopted?.stillRunning(id)) {
    if (b.force !== true) return fail(409, STILL_AT_WORK);
    await app.sync.endAdopted(id, "replaced");
  }
  // The history (of an imported session) and what a terminal wrote since the last round are stored
  // first, so the reply follows them. A session another process wrote to lately waits for force.
  const { openElsewhere } = await app.sync.beforeReply(id);
  const cwd = app.store.get(id)?.cwd;
  // A git worktree removed since, say.
  if (cwd && !existsSync(cwd)) return fail(400, `the folder is missing: ${cwd}`);
  // Claude Code resumes no conversation that one of its background sessions holds (held.ts, D0109).
  const holder = await holderOf(app, id);
  if (b.force !== true) {
    if (holder?.kind === "background" && holder.busy) return fail(409, STILL_AT_WORK);
    if (holder ? holder.kind === "interactive" && (holder.busy || openElsewhere) : openElsewhere) return fail(409, OPEN_IN_TERMINAL);
  }
  if (holder?.kind === "background" && !(await app.holders.release(holder.id))) {
    return fail(409, `a background session of Claude Code holds it and didn't let go. In a terminal: claude stop ${holder.id}`);
  }
  // Nothing awaits between this check and the turn starting, so two replies sent at once
  // can't both start one. A session shown running only because its transcript grows is no runner turn.
  const session = app.store.get(id);
  if (!session) return fail(404, "no such session");
  if (app.manage.deleting.has(id)) return fail(409, DELETING);
  if (app.manage.moving.has(id)) return fail(409, BUSY);
  const why = !app.sessions.isRunning(id) && app.sync.isLive(id) ? null : busy(session);
  if (why) return fail(409, why);
  return json({ session: app.sessions.reply(id, b.prompt, imagePath, images) } satisfies SessionResponse, 202);
}

async function answerApproval(req: Request, app: App, id: string, approvalId: string): Promise<Response> {
  if (!app.store.get(id)) return fail(404, "no such session");
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  if (b.decision !== "allow" && b.decision !== "deny") return fail(400, 'decision must be "allow" or "deny"');
  const session = app.sessions.answer(id, approvalId, b.decision, b.answers);
  if (!session) return fail(404, NO_APPROVAL);
  return "refused" in session ? fail(400, session.refused) : json({ session } satisfies SessionResponse);
}

/** The session's answer, or the refusal's. */
function answer(result: SessionMeta | Refused, status = 200): Response {
  return "error" in result && "status" in result ? fail(result.status, result.error) : json({ session: result as SessionMeta } satisfies SessionResponse, status);
}

/** POST /api/sessions/:id/<action>: the person's operations on a session (manage.ts, and stop in sessions.ts). */
async function manageSession(req: Request, app: App, id: string, action: string): Promise<Response> {
  if (!app.store.get(id)) return fail(404, "no such session");
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  switch (action) {
    case "rename":
      if (typeof b.title !== "string") return fail(400, "title must be a string");
      return answer(await app.manage.rename(id, b.title));
    case "archive":
      if (typeof b.archived !== "boolean") return fail(400, "archived must be true or false");
      return answer(app.manage.archive(id, b.archived));
    case "pin":
      if (typeof b.pinned !== "boolean") return fail(400, "pinned must be true or false");
      return answer(app.manage.pin(id, b.pinned));
    case "stop": {
      // A turn adopted from the runner before this one (D0126): its process is ended.
      if (await app.sync.endAdopted(id, "stopped")) return answer(app.store.get(id)!);
      const session = await app.sessions.interrupt(id);
      return session ? answer(session) : fail(409, NOT_RUNNING);
    }
    case "handover":
      return answer(
        await app.manage.handOver(id, ({ claudeSessionId, cwd, title, workspace }, unheard) =>
          app.holders.handOver({ claudeSessionId: claudeSessionId!, cwd, title, permissionMode: permissionModeFor(app.config, workspace), ...(unheard ? { unheard } : {}) }),
        ),
      );
    case "fork":
      return answer(await app.manage.fork(id), 201);
    case "delete": {
      const result = await app.manage.remove(id);
      return "deleted" in result ? json(result satisfies DeletedResponse) : fail(result.status, result.error);
    }
  }
  return fail(404, "not found");
}

/** GET /api/sessions: the unarchived sessions, or with ?archived=1 the archived ones. Pinned first, then newest first. */
function listSessions(app: App, url: URL): Response {
  const raw = url.searchParams.get("archived");
  if (raw !== null && raw !== "0" && raw !== "1") return fail(400, "archived must be 0 or 1");
  const archived = raw === "1";
  const sessions = app.store.list().filter((s) => (s.archived === true) === archived);
  // A stable sort: the store's order (newest first) stays within the pinned and the others.
  sessions.sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true));
  return json({ sessions } satisfies SessionsResponse);
}

async function postClipboard(req: Request, app: App): Promise<Response> {
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  const stored = app.clipboard.post(b);
  return typeof stored === "string" ? fail(400, stored) : json(stored satisfies ClipboardCapture);
}

/** The latest capture's PNG, for the pop-up's thumbnail. No path is taken from the request. */
function clipboardImage(app: App): Response {
  const path = app.clipboard.image();
  if (path === null) return fail(404, "no image");
  return new Response(Bun.file(path), { headers: { "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

/** PUT /api/workspaces/last: the workspace the person picked, for the next pop-up to open on (D0107). */
async function putLastWorkspace(req: Request, app: App): Promise<Response> {
  const input = await body(req);
  const name = input?.workspace;
  if (typeof name !== "string" || !app.config.workspaces.some((w) => w.name === name)) return fail(400, "workspace must be the name of one of the config's workspaces");
  app.store.lastWorkspace = name;
  return json({ lastUsed: name } satisfies LastWorkspaceResponse);
}

/** PUT /api/settings: the whole Settings, validated, written to the config file, put into effect and sent to every client. */
async function putSettings(req: Request, app: App): Promise<Response> {
  let value: unknown;
  try {
    value = await req.json();
  } catch {
    return json({ error: "the body must be JSON", field: "" } satisfies SettingsErrorResponse, 400);
  }
  const settings = validateSettings(value, app.config.settings);
  if ("field" in settings) return json(settings satisfies SettingsErrorResponse, 400);
  writeSettings(app.config.configPath, settings);
  applySettings(app.config, settings);
  const answer: Settings = settingsOf(settings, app.port());
  app.send({ type: "settings", settings: answer });
  return json(answer);
}

/** PUT /api/platform/shell: the shell's report, kept and sent to every client as a 'platform' message. */
async function putShellReport(req: Request, app: App): Promise<Response> {
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  const report = parseReport(b);
  if ("error" in report) return fail(400, report.error);
  app.shell.setReport(report);
  const answer = app.shell.response();
  app.send({ type: "platform", platform: answer });
  return json(answer satisfies PlatformResponse);
}

/**
 * POST /api/platform/open-screen-recording: the page cannot open System Settings itself, so the
 * shell on macOS is asked to, on its socket. 409 when none is connected.
 */
async function openScreenRecording(req: Request, app: App): Promise<Response> {
  if (!(await body(req))) return fail(400, "the body must be a JSON object");
  if (!app.shell.connected || app.shell.os !== "macos") return fail(409, NO_MAC_SHELL);
  app.sendShell({ type: "shell_action", action: "open_screen_recording" });
  return json({ sent: true } satisfies SentResponse, 202);
}

/** PUT /api/plugins/:id: turns a plugin on or off and sets its hotkey, in the config file, and sends the new list. */
async function putPlugin(req: Request, app: App, id: string): Promise<Response> {
  if (!app.plugins.has(id)) return fail(404, "no such plugin");
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  if (b.enabled !== undefined && typeof b.enabled !== "boolean") return fail(400, "enabled must be true or false");
  if (b.hotkey !== undefined && b.hotkey !== null && (typeof b.hotkey !== "string" || !b.hotkey.trim() || b.hotkey.length > 80)) return fail(400, "hotkey must be an accelerator or null");
  const setting = {
    ...(b.enabled !== undefined ? { enabled: b.enabled as boolean } : {}),
    ...(b.hotkey !== undefined ? { hotkey: b.hotkey === null ? null : (b.hotkey as string).trim() } : {}),
  };
  writePluginSetting(app.config.configPath, id, setting);
  app.config.plugins = { ...app.config.plugins, [id]: { ...app.config.plugins[id], ...setting } };
  app.plugins.changed();
  return json({ plugins: app.plugins.list() } satisfies PluginsResponse);
}

/** POST /api/plugins/:id/search: the plugin's search, answered when it is done. 409 when a newer search replaced it. */
async function openDetails(req: Request, app: App, id: string): Promise<Response> {
  if (!app.plugins.has(id)) return fail(404, "no such plugin");
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  if (typeof b.key !== "string" || !b.key || b.key.length > MAX_KEY) return fail(400, `key must be a string of 1 to ${MAX_KEY} characters`);
  try {
    const details = await app.plugins.details(id, b.key);
    if (!details) return fail(409, "the plugin is off or has no details");
    const res = json({ details } satisfies PluginDetailsResponse);
    // The browser keeps no copy either.
    res.headers.set("cache-control", "no-store");
    return res;
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return fail(why === "stopped" ? 409 : 502, why);
  }
}

/**
 * Whether the browser says the request came from another site's page. A GET without an Origin (an
 * <img>) passes refusal(); its Sec-Fetch-Site says where it came from.
 */
function crossSite(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  return site !== null && site !== "same-origin" && site !== "none";
}

/**
 * GET /api/commands?workspace=<name>&agent=<agent>, or ?session=<id>: the slash commands of a new
 * session there, or of that session (commands.ts, D0087).
 */
async function listCommands(req: Request, app: App, url: URL): Promise<Response> {
  // The first ask for a folder starts the agent there: not for another site's <img> to do.
  if (crossSite(req)) return fail(403, "commands are for the runner's own pages");
  const id = url.searchParams.get("session");
  const name = url.searchParams.get("workspace");
  const asked = url.searchParams.get("agent");
  if ((id === null) === (name === null)) return fail(400, "give workspace or session");
  let agent: AgentKind;
  let cwd: string;
  if (id !== null) {
    const session = app.store.get(id);
    if (!session) return fail(404, "no such session");
    agent = session.agent ?? DEFAULT_AGENT;
    cwd = session.cwd;
  } else {
    const workspace = app.config.workspaces.find((w) => w.name === name);
    if (!workspace) return fail(400, `unknown workspace "${name}"`);
    if (asked !== null && !AGENTS.includes(asked as AgentKind)) return fail(400, `agent must be one of ${AGENTS.join(", ")}`);
    agent = (asked as AgentKind | null) ?? agentFor(app.config, workspace.name);
    cwd = workspace.path;
  }
  if (!existsSync(cwd)) return fail(400, `the folder is missing: ${cwd}`);
  try {
    return json({ commands: await app.commands.get(agent, cwd) } satisfies CommandsResponse);
  } catch (e) {
    return fail(502, e instanceof Error ? e.message : String(e));
  }
}

/**
 * GET /api/plugins/:id/picture?key=: an avatar's picture (D0068), from the runner's memory or the plugin's
 * picture(). Never stored by the browser, and never run as anything but an image.
 */
async function getPicture(req: Request, app: App, id: string, key: string | null): Promise<Response> {
  // An image is the one answer another site can load and measure.
  if (crossSite(req)) return fail(403, "pictures are for the runner's own pages");
  if (!app.plugins.has(id)) return fail(404, "no such plugin");
  if (!key || key.length > MAX_KEY) return fail(400, `key must be a string of 1 to ${MAX_KEY} characters`);
  try {
    const picture = await app.plugins.picture(id, key, req.signal);
    if (!picture) return fail(404, "no picture");
    return new Response(new Blob([picture.bytes as Uint8Array<ArrayBuffer>]), {
      headers: {
        "content-type": picture.type,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'",
        "cross-origin-resource-policy": "same-origin",
      },
    });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return fail(why.startsWith("busy") ? 503 : 502, why);
  }
}

async function searchPlugin(req: Request, app: App, id: string): Promise<Response> {
  if (!app.plugins.has(id)) return fail(404, "no such plugin");
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  if (typeof b.query !== "string" || b.query.length > MAX_QUERY) return fail(400, `query must be a string of at most ${MAX_QUERY} characters`);
  if (b.submitted !== undefined && typeof b.submitted !== "boolean") return fail(400, "submitted must be true or false");
  const query = b.query.trim();
  try {
    const view = await app.plugins.search(id, query, b.submitted === true);
    if (!view) return fail(409, "the plugin is off or has no search");
    return json({ query, view } satisfies PluginSearchResponse);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return fail(why === "stopped" ? 409 : 502, why);
  }
}

/** POST /api/logins: starts a sign-in for an agent or a plugin (D0077), or gives back the one running for it. */
async function startLogin(req: Request, app: App): Promise<Response> {
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  let target: LoginTarget;
  const given = [b.agent, b.plugin, b.google].filter((v) => v !== undefined).length;
  if (given !== 1) return fail(400, "give agent, plugin or google");
  if (b.agent !== undefined) {
    if (!AGENTS.includes(b.agent as AgentKind)) return fail(400, `agent must be one of ${AGENTS.join(", ")}`);
    target = { agent: b.agent as AgentKind };
  } else if (b.plugin !== undefined) {
    if (typeof b.plugin !== "string" || !app.plugins.has(b.plugin)) return fail(404, "no such plugin");
    target = { plugin: b.plugin };
  } else {
    if (b.google !== true) return fail(400, "google must be true");
    target = { google: true };
  }
  const started = app.logins.start(target);
  if ("error" in started) return fail(409, started.error);
  return json({ login: started.login } satisfies LoginResponse, started.started ? 201 : 200);
}

/** POST /api/logins/:id/<action>: answer its question, give its code, or cancel it. */
async function loginAction(req: Request, app: App, id: string, action: string): Promise<Response> {
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  let result;
  if (action === "answer") {
    if (typeof b.question !== "string" || typeof b.value !== "string") return fail(400, "question and value must be strings");
    result = app.logins.answer(id, b.question, b.value);
  } else if (action === "code") {
    if (typeof b.code !== "string") return fail(400, "code must be a string");
    result = app.logins.code(id, b.code);
  } else result = app.logins.cancel(id);
  return "error" in result ? fail(result.status, result.error) : json({ login: result } satisfies LoginResponse);
}

/** GET /api/accounts/google: the linked accounts (never a token or a secret) and what a link asks for (D0081). */
async function googleAccounts(app: App): Promise<GoogleAccountsResponse> {
  await app.google.ready();
  return { accounts: app.google.list(), scopes: app.google.wanted() };
}

/** POST /api/accounts/google/remove: revokes the account at Google when it can, and forgets it (D0081). */
async function removeGoogle(req: Request, app: App): Promise<Response> {
  const b = await body(req);
  if (!b) return fail(400, "the body must be a JSON object");
  if (typeof b.email !== "string" || !b.email.trim() || b.email.length > 320) return fail(400, "email must be an address");
  const { removed, revoked } = await app.google.remove(b.email);
  if (!removed) return fail(404, "no such Google account");
  return json({ accounts: app.google.list(), revoked } satisfies GoogleRemoveResponse);
}

/** GET /api/welcome, and what POST /api/welcome/done answers after taking the first run's mark away (D0079). */
async function welcome(app: App): Promise<WelcomeResponse> {
  const agents = await app.agentStatus().catch(() => null);
  return welcomeOf(isFirstRun(app.config.dataDir), app.config.agent, agents, suggestWorkspaces(app.welcomeHome), app.config.workspaces.map((w) => w.path), app.welcomeHome);
}

async function handle(req: Request, app: App): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (req.method === "PUT" && path === "/api/settings") return putSettings(req, app);
  if (req.method === "PUT" && path === "/api/workspaces/last") return putLastWorkspace(req, app);
  if (req.method === "PUT" && path === "/api/platform/shell") return putShellReport(req, app);
  const pluginPut = req.method === "PUT" ? /^\/api\/plugins\/([a-z0-9-]+)$/.exec(path) : null;
  if (pluginPut) return putPlugin(req, app, pluginPut[1]!);
  if (req.method === "POST") {
    if (path === "/api/sessions") return startSession(req, app);
    if (path === "/api/platform/open-screen-recording") return openScreenRecording(req, app);
    if (path === "/api/clipboard") return postClipboard(req, app);
    if (path === "/api/images") return postImage(req, app);
    if (path === "/api/images/read") return readImage(req, app);
    if (path === "/api/logins") return startLogin(req, app);
    if (path === "/api/update/check" || path === "/api/update/install") {
      if (!(await body(req))) return fail(400, "the body must be a JSON object");
      if (path === "/api/update/check") return json((await app.updates.check()) satisfies UpdateInfo);
      const started = app.updates.install();
      return "current" in started ? json(started satisfies UpdateInfo, 202) : fail(409, started.error);
    }
    if (path === "/api/accounts/google/remove") return removeGoogle(req, app);
    if (path === "/api/welcome/done") {
      if (!(await body(req))) return fail(400, "the body must be a JSON object");
      clearFirstRun(app.config.dataDir);
      return json((await welcome(app)) satisfies WelcomeResponse);
    }
    const login = /^\/api\/logins\/([0-9a-f-]{36})\/(answer|code|cancel)$/.exec(path);
    if (login) return loginAction(req, app, login[1]!, login[2]!);
    if (path === "/api/plugins/reload") {
      if (!(await body(req))) return fail(400, "the body must be a JSON object");
      await app.plugins.load();
      return json({ plugins: app.plugins.list() } satisfies PluginsResponse);
    }
    const pluginSearch = /^\/api\/plugins\/([a-z0-9-]+)\/search$/.exec(path);
    if (pluginSearch) return searchPlugin(req, app, pluginSearch[1]!);
    const pluginDetails = /^\/api\/plugins\/([a-z0-9-]+)\/details$/.exec(path);
    if (pluginDetails) return openDetails(req, app, pluginDetails[1]!);
    const messages = /^\/api\/sessions\/([^/]+)\/messages$/.exec(path);
    if (messages) return reply(req, app, messages[1]!);
    const approval = /^\/api\/sessions\/([^/]+)\/approvals\/([^/]+)$/.exec(path);
    if (approval) return answerApproval(req, app, approval[1]!, approval[2]!);
    const op = /^\/api\/sessions\/([^/]+)\/(rename|archive|pin|stop|handover|fork|delete)$/.exec(path);
    if (op) return manageSession(req, app, op[1]!, op[2]!);
  }
  if (req.method === "GET") {
    if (path === "/api/workspaces") {
      const workspaces = app.config.workspaces.map((w) => ({ ...w, exists: existsSync(w.path), agent: agentFor(app.config, w.name) }));
      const last = app.store.lastWorkspace;
      const lastUsed = workspaces.some((w) => w.name === last) ? last : null;
      return json({ workspaces, lastUsed } satisfies WorkspacesResponse);
    }
    if (path === "/api/settings") return json(settingsOf(app.config.settings, app.port()) satisfies Settings);
    if (path === "/api/platform") return json(app.shell.response() satisfies PlatformResponse);
    if (path === "/api/update") return json(app.updates.info() satisfies UpdateInfo);
    if (path === "/api/agents") return json((await app.agentStatus()) satisfies AgentsResponse);
    if (path === "/api/welcome") return json((await welcome(app)) satisfies WelcomeResponse);
    if (path === "/api/sessions") return listSessions(app, url);
    if (path === "/api/commands") return listCommands(req, app, url);
    if (path === "/api/plugins") return json({ plugins: app.plugins.list() } satisfies PluginsResponse);
    if (path === "/api/accounts/google") return json((await googleAccounts(app)) satisfies GoogleAccountsResponse);
    const loginGet = /^\/api\/logins\/([0-9a-f-]{36})$/.exec(path);
    if (loginGet) {
      const login = app.logins.get(loginGet[1]!);
      return login ? json({ login } satisfies LoginResponse) : fail(404, NO_LOGIN);
    }
    const pluginView = /^\/api\/plugins\/([a-z0-9-]+)\/view$/.exec(path);
    if (pluginView) {
      if (!app.plugins.has(pluginView[1]!)) return fail(404, "no such plugin");
      const fresh = url.searchParams.get("fresh");
      if (fresh !== null && fresh !== "0" && fresh !== "1") return fail(400, "fresh must be 0 or 1");
      const view = app.plugins.view(pluginView[1]!, fresh === "1");
      return view ? json(view) : fail(409, "the plugin is off or has no view");
    }
    const pluginPicture = /^\/api\/plugins\/([a-z0-9-]+)\/picture$/.exec(path);
    if (pluginPicture) return getPicture(req, app, pluginPicture[1]!, url.searchParams.get("key"));
    const events = /^\/api\/sessions\/([^/]+)\/events$/.exec(path);
    if (events) {
      if (!app.store.get(events[1]!)) return fail(404, "no such session");
      const raw = url.searchParams.get("after");
      if (raw !== null && !/^\d+$/.test(raw)) return fail(400, "after must be a whole number");
      // An imported session's events are read from its transcript the first time they are asked for.
      await app.sync.load(events[1]!);
      return json({ events: app.store.events(events[1]!, raw === null ? 0 : Number(raw)) } satisfies EventsResponse);
    }
    if (path === "/api/notifications") {
      const raw = url.searchParams.get("after");
      if (raw !== null && !/^\d+$/.test(raw)) return fail(400, "after must be a whole number");
      return json(app.notifications.after(raw === null ? 0 : Number(raw)) satisfies NotificationsResponse);
    }
    if (path === "/api/clipboard") return json(app.clipboard.get() ?? {});
    if (path === "/api/clipboard/image") return clipboardImage(app);
    if (path.startsWith("/api/images/")) return getImage(path.slice("/api/images/".length), app);
    if (path === "/health") return json({ ok: true, version: VERSION, build: app.build, loginSession: app.loginSession } satisfies HealthResponse);
    if (path === "/") return page("chat.html");
    if (path === "/prompt") return page("prompt.html");
    if (path === "/dock") return page("dock.html");
    // Settings in a browser: the dock's page, which opens into it there (D0088).
    if (path === "/settings") return page("dock.html");
    // The first run in a browser: the dock's page, which opens into it there (D0085).
    if (path === "/welcome") return page("dock.html");
    if (path.startsWith("/assets/")) {
      const rel = normalize(path.slice("/assets/".length));
      if (rel.startsWith("..") || rel.startsWith("/")) return fail(404, "not found");
      return page(rel);
    }
  }
  return fail(404, "not found");
}

/** Every WebSocket client is subscribed to this one topic. */
const TOPIC = "all";
/** And the shell's sockets to this one too, for what only the shell is asked (shell_action). */
const SHELL_TOPIC = "shell";

/**
 * Starts the runner. `driver` replaces the agent the config asks for, `mounts` the rule for image
 * paths (by default this layout's: /mnt for windows-wsl, <temp>/cleat/ on macOS and Linux), and `sync` the transcript sync's reader and timings (all for tests:
 * CI has no /mnt/c and no transcripts). With the fake agent there are no transcripts to read, Claude Code's or Codex's.
 * `ops` replaces what renames, forks and deletes transcripts (manage.ts): with the fake agent, nothing does.
 * `logins.agent` replaces the agents' login commands (with the fake agent: login-fake.ts, which signs nothing in).
 * `welcomeHome` is where the first run's suggested folders are looked for (D0079).
 * `updates` replaces how new versions are asked for and installed (D0098); with the fake agent nothing is asked by itself.
 * `naming.agent` is what names sessions (D0104); with the fake agent nothing does.
 * `google.fetcher` is how the Google accounts reach Google (D0081): tests pass a fake token endpoint.
 */
export function startServer(
  config: Config,
  driver: AgentDriver = driverFor(config),
  mounts: ImageRule = defaultImageRule(),
  sync: Partial<SyncOptions> = {},
  ops: TranscriptOps = config.fakeAgent ? fakeOps() : sdkOps(),
  agentStatus: AgentStatusSource = config.fakeAgent ? fakeStatus() : machineStatus(),
  plugins: { agent?: PluginAgent; builtInDir?: string } = {},
  logins: { agent?: (agent: AgentKind) => AgentLogin | null; timeoutMs?: number } = {},
  welcomeHome: string = homedir(),
  google: { fetcher?: Fetch } = {},
  updates: Pick<UpdatesOptions, "current" | "latest" | "install"> = {},
  naming: { agent?: Pick<PluginAgent, "ask"> } = {},
  holders: Holders = config.fakeAgent ? noHolders() : claudeHolders(),
): Runner {
  // A turn whose Claude Code still runs after the runner before this one stopped is adopted (D0126).
  const processes = new TurnProcesses(config.dataDir);
  const store = new Store(config.dataDir, (id) => processes.stillRunning(id));
  const send = (message: ServerMessage) => void server.publish(TOPIC, JSON.stringify(message));
  const sendShell = (message: ServerMessage) => void server.publish(SHELL_TOPIC, JSON.stringify(message));
  const shell = new ShellState(layoutOrNull(), VERSION);
  const notifications = new Notifications((notification) => send({ type: "notification", notification }));
  const commands = new Commands(driver);
  const sessions = new Sessions(store, commands.watched(), send, notifications, (workspace) => permissionModeFor(config, workspace));
  const transcriptSync = new Sync(store, sessions, send, config.workspaces, config.dataDir, {
    ...(config.fakeAgent ? { transcripts: noTranscripts(), codex: noThreads() } : {}),
    ...sync,
  });
  sessions.processes = processes;
  transcriptSync.adopted = processes;
  const manage = new Manage(store, sessions, transcriptSync, ops, send);
  const namer = naming.agent ?? (config.fakeAgent ? null : claudePluginAgent());
  const names = namer && new Naming({ dataDir: config.dataDir, store, sessions, agent: namer, send, task: (id) => transcriptSync.taskOf(id), write: (session) => manage.retitle(session) });
  transcriptSync.naming = names;
  const pictures = namer && new Pictures(config.dataDir, namer);
  sessions.watcher = {
    turnStarted(id) {
      transcriptSync.turnStarted(id);
      void names?.look();
    },
    turnEnded: (id) => transcriptSync.turnEnded(id),
    turnWrote: (id, key) => transcriptSync.turnWrote(id, key),
  };
  // An account linked, removed or imported: the pages hear it, and the plugins that use Google look again.
  const googleSet: GoogleAccounts = new GoogleAccounts({
    dataDir: config.dataDir,
    ...(google.fetcher ? { fetcher: google.fetcher } : {}),
    wanted: () => pluginSet.googleScopes(),
    changed: (accounts) => {
      send({ type: "google_accounts", accounts });
      pluginSet.refreshGoogle();
    },
  });
  const pluginSet: Plugins = new Plugins({
    builtInDir: plugins.builtInDir ?? BUILT_IN_DIR,
    userDir: config.pluginsDir,
    settings: () => config.plugins,
    dataDir: config.dataDir,
    agent: plugins.agent ?? (config.fakeAgent ? fakePluginAgent() : claudePluginAgent()),
    send,
    google: googleSet,
  });
  const loginSet = new Logins({
    send,
    agent: logins.agent ?? (config.fakeAgent ? () => fakeAgentLogin() : (agent) => agentLogin(agent, layoutOrNull())),
    plugin: (id) => pluginSet.loginOf(id),
    google: () => async (io) => {
      const account = await googleSet.link(io);
      return `Linked ${account.email}: ${account.scopes.length ? account.scopes.map(scopeName).join(", ") : "no Google access yet"}.`;
    },
    // Signed in: the agents' lines are asked again, and the plugin's switch line and tab are brought up to date.
    done: (target) => {
      if ("agent" in target) void agentStatus(true);
      // A Google link: the store's own change has told the pages and the plugins already.
      else if ("google" in target) return;
      else {
        pluginSet.changed();
        pluginSet.view(target.plugin, true);
      }
    },
    ...(logins.timeoutMs !== undefined ? { timeoutMs: logins.timeoutMs } : {}),
  });
  const updateSet = new Updates({
    dataDir: config.dataDir,
    busy: () => store.list().some(cutOffByRestart),
    changed: (update) => send({ type: "update", update }),
    ...updates,
  });
  const app: App = { config, pictures, store, sessions, commands, sync:transcriptSync, manage, holders, clipboard: new Clipboard(mounts), notifications, build: buildId(config.buildId), loginSession: config.loginSession ?? loginSession(), mounts, shell, plugins: pluginSet, google: googleSet, agentStatus, logins: loginSet, updates: updateSet, welcomeHome, port: () => server.port ?? config.port, send, sendShell };
  const server = Bun.serve<SocketData>({
    hostname: HOST,
    port: config.port,
    async fetch(req, srv) {
      const why = refusal(req, srv.port ?? config.port);
      if (why) return fail(403, why);
      try {
        const url = new URL(req.url);
        if (req.method === "GET" && url.pathname === "/ws") {
          // The shell connects as ?client=shell: its sockets say whether it runs (GET /api/platform).
          const data: SocketData = { shell: url.searchParams.get("client") === "shell" };
          return srv.upgrade(req, { data }) ? undefined : fail(400, "expected a WebSocket upgrade");
        }
        return await handle(req, app);
      } catch (e) {
        console.error(e);
        return fail(500, "internal error");
      }
    },
    websocket: {
      open(ws) {
        ws.subscribe(TOPIC);
        ws.send(JSON.stringify({ type: "hello", sessions: store.list(), build: app.build } satisfies ServerMessage));
        if (ws.data.shell) {
          ws.subscribe(SHELL_TOPIC);
          shell.connect();
          send({ type: "platform", platform: shell.response() });
        }
      },
      // Clients send nothing (docs/protocol.md): whatever arrives is ignored.
      message() {},
      close(ws) {
        if (ws.data.shell && shell.disconnect()) send({ type: "platform", platform: shell.response() });
      },
    },
  });
  const port = server.port ?? config.port;
  transcriptSync.start();
  if (!config.fakeAgent) updateSet.start();
  // The plugins' old Google grants are imported once they are loaded (D0081).
  const pluginsLoaded = pluginSet
    .load()
    .catch((e) => console.error("loading the plugins failed", e))
    .then(() => googleSet.ready());
  return {
    port,
    url: `http://${HOST}:${port}`,
    plugins: pluginSet,
    pluginsLoaded,
    async stop() {
      loginSet.stop();
      updateSet.stop();
      commands.stop();
      pluginSet.stop();
      await names?.stop();
      await transcriptSync.stop();
      await sessions.stop();
      await server.stop(true);
    },
  };
}

// The contract between the runner, the web pages and the Windows shell.
// docs/protocol.md describes it in prose. Change both together.

export const DEFAULT_PORT = 4777;
export const HOST = "127.0.0.1";

/** running: a turn is in progress. waiting_approval: a tool call waits for Allow / Deny.
 *  idle: the turn finished, a reply continues it. error: the turn failed, a reply may retry. */
export type SessionStatus = "running" | "waiting_approval" | "idle" | "error";

/** The permission mode a session asks for (config `permissionMode`). Nothing else is ever passed to the SDK. */
export type PermissionMode = "auto" | "default";

/**
 * Which agent runs a session: Claude Code through the Claude Agent SDK, or OpenAI Codex through the
 * Codex SDK (docs/agents.md). Config `agent`, per workspace too, and StartSessionRequest.agent.
 */
export type AgentKind = "claude" | "codex";
export const AGENTS: readonly AgentKind[] = ["claude", "codex"];

export interface Workspace {
  name: string;
  /** Absolute WSL path, with ~ expanded. */
  path: string;
  /** False when the folder is missing: the UI shows it disabled. */
  exists: boolean;
  /** The agent a new session here runs on: the workspace's own `agent`, else the top-level one. Absent from a runner before it: read as "claude". */
  agent?: AgentKind;
}

/**
 * cleat: started by the runner. terminal: a Claude Code session the runner found in a workspace's
 * transcripts (started in a terminal, or anywhere else) and imported. See docs/protocol.md, "Terminal sessions".
 */
export type SessionSource = "cleat" | "terminal";

export interface SessionMeta {
  /** The runner's id for the session (a UUID). Stable across turns, and across restarts for imported ones. */
  id: string;
  /**
   * The agent's own id for the conversation, known after the first turn starts, and used to resume:
   * Claude Code's session id, or Codex's thread id for a session whose `agent` is "codex".
   */
  claudeSessionId: string | null;
  /** The agent that runs the session's turns, chosen when it starts; every reply goes to the same one. Absent reads as "claude". */
  agent?: AgentKind;
  workspace: string;
  cwd: string;
  /** First line of the first prompt, cut to 80 characters. An imported session's: its custom title, else summary, else first prompt. */
  title: string;
  /** Where the session came from. The runner always sends it; a session stored before it existed reads as "cleat". */
  source?: SessionSource;
  status: SessionStatus;
  /**
   * True while the session is running only because its transcript grows: a turn arriving from a
   * terminal (or any other Claude Code), not one the runner runs. Absent otherwise.
   */
  terminalTurn?: true;
  /**
   * The agents the running turn waits on: Claude Code's background subagents and workflows, while
   * they work. The turn stays `running` until they are done and the agent has said what came of them.
   * Absent when there are none, and always once the turn has ended.
   */
  agents?: BackgroundAgent[];
  /**
   * Replies sent while the turn runs that its agent hasn't taken up yet, oldest first (D0117). Claude
   * Code takes each after the step under way, as its own prompt does; then it is a `user` event and
   * leaves this list. Absent when there are none, and always once the turn has ended.
   */
  queued?: QueuedReply[];
  createdAt: string;
  updatedAt: string;
  /** seq of the session's newest stored event. */
  lastSeq: number;
  /**
   * The permission mode in effect, as Claude Code reports it at the start of each turn (and when it
   * changes): "auto", "default", or another of the SDK's modes. Absent until the first turn reports it.
   */
  permissionMode?: string;
  /** Hidden from the default lists, kept on disk (POST .../archive). Absent when not archived. */
  archived?: true;
  /** Listed before the others (POST .../pin). Absent when not pinned. */
  pinned?: true;
}

/** A background agent a turn waits on (SessionMeta.agents). */
export interface BackgroundAgent {
  /** Claude Code's task id. */
  id: string;
  /** What it was asked to do, in the agent's own few words ("Research market leaders"). */
  description: string;
  /** Its kind of agent ("general-purpose", a custom agent's name), "workflow", or "shell" for a background command. Absent when not said. */
  type?: string;
  /**
   * The tool it used last, by name ("Read", "mcp__<server>__<tool>"), from Claude Code's task_progress:
   * what the page shows it doing. Absent until it has used one, and for a shell.
   */
  lastTool?: string;
  /**
   * A subagent the turn's current call runs in the foreground (the Agent tool without run_in_background):
   * listed so the person sees where the work is, but the turn doesn't wait on it, its call does. Absent otherwise.
   */
  foreground?: true;
}

/** How a background agent or shell ended (SessionEvent task_ended). "cut_off": it was still at work when the turn ended (Stop, a failure, the runner stopping), and ended with it. */
export type TaskEnd = "completed" | "failed" | "stopped" | "cut_off";

/** A reply waiting for the running turn to take it up (SessionMeta.queued). */
export interface QueuedReply {
  id: string;
  text: string;
  /** How many pictures go with it. Absent for none. */
  pictures?: number;
}

interface EventBase {
  /** Per session, starts at 1, no gaps. */
  seq: number;
  /** ISO time. */
  ts: string;
}

export type SessionEvent = EventBase &
  (
    /** `images`: the pictures pasted into the text, in the order its "[Image #n]" names them (D0056). */
    | { kind: "user"; text: string; imagePath?: string; images?: string[] }
    | { kind: "assistant_text"; text: string }
    | { kind: "tool_use"; toolUseId: string; name: string; input: unknown }
    | { kind: "tool_result"; toolUseId: string; content: string; isError: boolean }
    | { kind: "approval_request"; approvalId: string; toolUseId?: string; toolName: string; input: unknown; reason?: string }
    /** `answers`: an AskUserQuestion's, allowed: each question's text and the person's answer (D0039). */
    | { kind: "approval_resolved"; approvalId: string; decision: ApprovalDecision; answers?: QuestionAnswers }
    | { kind: "result"; ok: boolean; text?: string; costUsd?: number; durationMs?: number }
    /** A call the auto-mode classifier (or a deny rule, or the mode) denied without asking the person. `input` is a one-line summary. */
    | { kind: "auto_denied"; toolUseId: string; toolName: string; input?: string; reason?: string }
    /** Once per session: it asked for `requested` but Claude Code runs it in `mode`, so calls come to the person. */
    | { kind: "permission_mode"; requested: PermissionMode; mode: string }
    /** `unsent`: replies queued for the turn that it never took up, given back to the person (D0117). */
    | { kind: "error"; message: string; unsent?: string[] }
    /** The person stopped the turn (POST .../stop): it was interrupted, and the session is idle. `unsent` as on error. */
    | { kind: "stopped"; unsent?: string[] }
    /**
     * A background agent, workflow or shell (SessionMeta.agents) ended: it came back, failed, was stopped, or was
     * cut off with the turn. `toolUseId`: the call that started it, when known. `type` as on BackgroundAgent.
     */
    | { kind: "task_ended"; taskId: string; toolUseId?: string; description: string; type?: string; status: TaskEnd }
  );

export type SessionEventKind = SessionEvent["kind"];
export type ApprovalDecision = "allow" | "deny";
/**
 * The person's answers to an AskUserQuestion call: each question's text and its answer, an option's
 * label, several labels joined by ", " for a multiSelect one, or their own words (D0039).
 */
export type QuestionAnswers = Record<string, string>;
/** The tool whose approval carries answers. */
export const ASK_USER_QUESTION = "AskUserQuestion";

/** What the runner sends on the WebSocket at /ws. Clients send nothing. */
export type ServerMessage =
  /**
   * `build`: the runner's build id (a hash of the code and pages it serves). A page that sees it
   * change on a reconnect reloads itself, so a runner restarted onto new pages never leaves an open
   * window drawing the old ones (D0054).
   */
  | { type: "hello"; sessions: SessionMeta[]; build: string }
  | { type: "session"; session: SessionMeta }
  /** The session was deleted (POST .../delete): its record and events are gone. */
  | { type: "removed"; sessionId: string }
  | { type: "event"; sessionId: string; event: SessionEvent }
  /** A piece of assistant text as it streams. Not stored: the full text follows as an assistant_text event. */
  | { type: "delta"; sessionId: string; text: string }
  /** A notification as it is recorded. Not replayed on connect: GET /api/notifications has the kept ones. */
  | { type: "notification"; notification: Notification }
  /** The whole Settings, after every change (PUT /api/settings). Not sent on connect: GET /api/settings has them. */
  | { type: "settings"; settings: Settings }
  /** GET /api/update's answer, whenever it changes: a check, a new version found, an update starting or failing. */
  | { type: "update"; update: UpdateInfo }
  /** GET /api/platform's answer, whenever the shell's side changes: a report, or the shell connecting or going. */
  | { type: "platform"; platform: PlatformResponse }
  /**
   * Something the shell is asked to do (POST /api/platform/open-screen-recording). Sent only to the
   * sockets that connected as the shell (/ws?client=shell), never to the pages.
   */
  | { type: "shell_action"; action: ShellAction }
  /** GET /api/plugins's answer, whenever it changes (loaded again, a plugin turned on or off, a hotkey changed). The shell registers the hotkeys from it. */
  | { type: "plugins"; plugins: PluginInfo[] }
  /** A plugin's view, each time it is worked out again (a refresh that GET /api/plugins/:id/view started). */
  | { type: "plugin_view"; plugin: string; view: PluginViewResponse }
  /** A sign-in the runner runs (POST /api/logins, D0077), each time it changes: a line, a link, a question, its end. */
  | { type: "login"; login: LoginState }
  /** GET /api/accounts/google's accounts, whenever one is linked, gets a new scope or is removed (D0081). */
  | { type: "google_accounts"; accounts: GoogleAccount[] };

export type Theme = "system" | "light" | "dark";

/** The Windows shell's own settings. The runner only stores them; the shell applies them. */
export interface ShellSettings {
  /** Electron accelerators, e.g. "Alt+Space": New task, Snip, and the chat in the notch (D0046). No two the same. */
  hotkey: string;
  snipHotkey: string;
  /** Absent from settings written before it: the shell and the pages then use its default (⌘⇧J on a Mac, Ctrl+Alt+J elsewhere). */
  chatHotkey?: string;
  dock: boolean;
  /** The chat in the island stays when the person clicks elsewhere or another app takes the keyboard (D0110). Absent: false, it is put away. */
  chatStaysOpen?: boolean;
  startOnLogin: boolean;
}

/**
 * What the dock opens on, by the side the pointer enters the notch (or the pill) from (D0060):
 * "sessions", or a plugin's id. One that is off or gone opens the sessions.
 */
export interface NotchSides { left: string; right: string; below: string }

/**
 * The user's settings, owned by the runner and kept in its config file (docs/protocol.md, "Settings").
 * `port` is the port the runner serves on: read-only here, it is changed only in the file.
 */
export interface Settings {
  theme: Theme;
  permissionMode: PermissionMode;
  /**
   * The agent new sessions run on: "claude" when left out of the file. The runner always sends it;
   * a PUT that leaves it out keeps the current one (clients from before it existed send none).
   */
  agent?: AgentKind;
  /** In order: the first is the default when none was used. `path` as written (it may start with ~/). */
  workspaces: { name: string; path: string; permissionMode?: PermissionMode; agent?: AgentKind }[];
  /** null until something sets it: the shell then sends its local values once and reads them from here after. */
  shell: ShellSettings | null;
  /**
   * "sessions" on every side when left out of the file. The runner always sends it; a PUT that
   * leaves it out keeps the current one (clients from before it existed send none).
   */
  notchSides?: NotchSides;
  port: number;
}

/** The three layouts (docs/platforms.md; src/shell/platform.ts detectLayout). */
export type Layout = "windows-wsl" | "macos" | "linux";

/** macOS's answer for Screen Recording (Electron's systemPreferences.getMediaAccessStatus("screen")). */
export type ScreenAccess = "not-determined" | "granted" | "denied" | "restricted" | "unknown";

/** The shell's side, as it reports it with PUT /api/platform/shell: at its start and whenever any of it changes. */
export interface ShellReport {
  /** The OS the shell runs on. */
  os: "windows" | "macos" | "linux";
  /** Whether start on login is set now (Electron's login item, the launch agent or the autostart file); null when it could not be read. */
  startOnLogin: boolean | null;
  /** Whether each hotkey of the settings is registered now. False: another program holds it, or the desktop refuses global shortcuts. `chatHotkey` is absent from a shell from before it. */
  hotkeys: { hotkey: boolean; snipHotkey: boolean; chatHotkey?: boolean };
  /** False when the dock is an opaque window the island's size (Linux on X11 without a compositor). */
  dockTransparent: boolean;
  /** macOS only: whether the snip may capture the screens. Absent elsewhere. */
  screenRecording?: ScreenAccess;
}

/** What the shell can be asked to do through the runner: open System Settings at Screen Recording (macOS). */
export type ShellAction = "open_screen_recording";

/** GET /api/platform: this machine's layout, the runner (running, since it answers) and the shell as it last reported. */
export interface PlatformResponse {
  /** Null only when CLEAT_PLATFORM names no layout (docs/platforms.md). */
  layout: Layout | null;
  runner: { running: true; version: string };
  /**
   * connected: a shell holds a socket at /ws?client=shell now. report: its last report, kept while it
   * is connected; null before its first, and once its last socket closed.
   */
  shell: { connected: boolean; report: (ShellReport & { reportedAt: string }) | null };
}

/**
 * GET /api/update, and what POST /api/update/check and /install answer (D0098). `current`: the version this runner runs;
 * `latest`: the newest release GitHub named, null before the first answer or with none; `available`: it is newer.
 * `notesUrl`: that release's page. `error`: why the last check or update the person asked for failed, as a line to show.
 */
export interface UpdateInfo {
  current: string;
  latest: string | null;
  available: boolean;
  notesUrl: string | null;
  status: "idle" | "checking" | "installing";
  error: string | null;
  /** When GitHub last answered (ISO 8601). */
  checkedAt: string | null;
}

export interface Notification {
  /** Global, starts at 1 each time the runner starts. GET /api/notifications?after=<seq> returns the later ones. */
  seq: number;
  ts: string;
  kind: "finished" | "needs_approval" | "error";
  sessionId: string;
  title: string;
  body: string;
}

export interface ClipboardCapture {
  capturedAt: string;
  text?: string;
  /** WSL path (/mnt/c/...) of the saved image. */
  imagePath?: string;
}

// Request and response bodies.
/** build: a hash of the code the runner process loaded. `start` and `up` restart a runner whose build differs from the repo's. */
/**
 * `loginSession`: the macOS login (audit) session the runner runs in (login-session.ts, D0073), or
 * null elsewhere or when it can't be told. `cleat start` replaces a runner from another one.
 */
export interface HealthResponse { ok: true; version: string; build: string; loginSession?: string | null }
/** `lastUsed`: the workspace last picked in the pop-up or started in, whichever came last. */
export interface WorkspacesResponse { workspaces: Workspace[]; lastUsed: string | null }
/** PUT /api/workspaces/last: the workspace picked in the pop-up, which the next one opens on (D0107). */
export interface LastWorkspaceRequest { workspace: string }
export interface LastWorkspaceResponse { lastUsed: string }
/** Where a slash command comes from: Claude Code itself, the workspace's .claude, the person's own ~/.claude, a plugin, or any other skill. */
export type CommandSource = "builtin" | "project" | "user" | "plugin" | "skill";
/** One slash command: typed as `/name`, with `argumentHint` for what may follow it. */
export interface SlashCommand {
  /** Without its slash. */
  name: string;
  /** One line. */
  description: string;
  source: CommandSource;
  argumentHint?: string;
  /** Other names that run it. */
  aliases?: string[];
}
/** GET /api/commands?workspace=<name>&agent=<agent>, or ?session=<id> (D0087). Empty for an agent without any (Codex). */
export interface CommandsResponse { commands: SlashCommand[] }
export interface SessionsResponse { sessions: SessionMeta[] }
/**
 * agent: run this session on that agent, instead of the workspace's (config `agent`). images: the
 * paths POST /api/images answered, in the order the prompt's "[Image #n]" names them (D0056).
 */
export interface StartSessionRequest { workspace: string; prompt: string; imagePath?: string; images?: string[]; agent?: AgentKind }
/** force: reply even when another process wrote to the transcript in the last two minutes (else 409, OPEN_IN_TERMINAL), or a background session of Claude Code works on it (else 409, STILL_AT_WORK): that one is stopped. */
export interface ReplyRequest { prompt: string; imagePath?: string; images?: string[]; force?: boolean }
/** POST /api/images: a pasted picture as a base64 PNG (D0056). */
export interface ImageUploadRequest { data: string }
/** 201: where the runner saved it, to name in a StartSessionRequest's or ReplyRequest's images. */
export interface ImageUploadResponse { imagePath: string }
/** POST /api/images/read (D0131): a picture the pop-up has (a pasted one's imagePath, or a snip's). */
export interface ImageReadRequest { imagePath: string }
/** 200: what kind of thing it shows, then its text, most telling first (D0132); "" when it couldn't be read. Only for the pop-up's guess at where a task goes. */
export interface ImageReadResponse { about: string }
/** The 409 error for a reply to a session another process is writing to, without force. */
export const OPEN_IN_TERMINAL = "it looks open in a terminal: reply with force to continue it here anyway";
/** The 409 error for a reply to a session that a background session of Claude Code is working on, without force (D0109). */
export const STILL_AT_WORK = "it is still at work in the background: reply with force to stop that and continue it here";
export interface SessionResponse { session: SessionMeta }
/** POST /api/sessions/:id/rename. The title is cut as any title (its first line, 80 characters). */
export interface RenameRequest { title: string }
/** POST /api/sessions/:id/archive: true archives, false brings it back. */
export interface ArchiveRequest { archived: boolean }
/** POST /api/sessions/:id/pin. */
export interface PinRequest { pinned: boolean }
/** POST /api/sessions/:id/delete answers with the id that is gone. */
export interface DeletedResponse { deleted: string }
/** The 409 for deleting a session that came from the terminal: those are only archived. */
export const TERMINAL_NOT_DELETED = "a session from the terminal is not deleted here: archive it instead";
/** The 409 for stopping a session the runner runs no turn of. */
export const NOT_RUNNING = "no turn of this session is running here";
/** The 409 for moving a session to the terminal that Claude Code can't go on with there: a Codex one, or one without a conversation yet (D0113). */
export const NOT_HANDED_OVER = "only a Claude Code session with a conversation can be moved to the terminal";
export interface EventsResponse { events: SessionEvent[] }
/** `answers`: required to allow an AskUserQuestion call, refused for any other tool. */
export interface ApprovalRequest { decision: ApprovalDecision; answers?: QuestionAnswers }
/** imagePath may be a Windows path (C:\...) here; the runner stores the WSL path. */
export interface ClipboardPostRequest { text?: string; imagePath?: string }
export interface NotificationsResponse { notifications: Notification[]; latest: number }
export interface ErrorResponse { error: string }
/**
 * Whether an agent is logged in (D0073): "in" or "out" when its own command answered that, "unknown"
 * when the answer could not be had (the command timed out, could not start, failed without saying,
 * or the macOS keychain it reads cannot be reached from the runner). Only "out" is a definite no.
 */
export type AgentLogin = "in" | "out" | "unknown";
/**
 * One agent as `cleat doctor` checks it: installed (its version) and logged in. `loggedIn` is
 * `login === "in"`. `reason` says why the login could not be checked (null unless `login` is
 * "unknown"). `detail` is the line to show, `fix` what to do when it can't run (empty when it can).
 * `plan`: what the login is on ("Claude Max", "ChatGPT"), when the agent says it.
 */
export interface AgentStatus { agent: AgentKind; installed: boolean; version: string | null; loggedIn: boolean; login: AgentLogin; reason: string | null; detail: string; fix: string; plan?: string }
/** GET /api/agents: both agents, Claude Code first, and when they were checked (answers are kept 30 seconds). */
export interface AgentsResponse { agents: AgentStatus[]; checkedAt: string }

// ---------- The first run (D0079), in the dock's island (D0085) ----------

/**
 * GET /api/welcome: whether the config is new (`firstRun`: written by the runner or `cleat setup --yes`
 * and not yet finished in the island), whether the default `agent` is installed and logged in,
 * and so whether the dock opens its island into the first run (`open`: either of the two). `suggestions`: folders under
 * `home` that look like projects and are not workspaces yet, newest first. POST /api/welcome/done
 * (body `{}`) takes the first run's mark away and answers the same, with `firstRun` false.
 */
export interface WelcomeResponse { firstRun: boolean; agent: AgentKind; loggedIn: boolean; open: boolean; home: string; suggestions: string[] }

// ---------- Sign-ins (D0077) ----------

/**
 * What a sign-in is for: an agent's own login (Claude Code's `auth login`, `codex login`), a plugin's
 * login(), or linking a Google account to the runner's store (D0081).
 */
export type LoginTarget = { agent: AgentKind } | { plugin: string } | { google: true };
/** One answer a choice question offers: `value` is what is sent back, `label` what the page shows. */
export interface LoginChoice { value: string; label: string }
/**
 * What the sign-in asks the person now. `text` and `secret` take a line (a secret is typed hidden and
 * never shown again); `choice` takes one of `choices`' values. `initial`: the answer offered ("" for none).
 */
export interface LoginQuestion { id: string; text: string; kind: "text" | "secret" | "choice"; choices: LoginChoice[]; initial: string }
export type LoginStatus = "running" | "done" | "failed" | "cancelled";
/**
 * A sign-in as the pages follow it. `url`: the page to sign in on (http or https), null before there is
 * one; `open`: whether the page should open it in the browser itself (false when the agent opens it).
 * `code`: the agent waits for a code pasted from that page (Claude Code). `lines`: what it said, the
 * last ones, never a secret. `result`: once it ended, the line it gave or why it failed.
 */
export interface LoginState {
  id: string;
  target: LoginTarget;
  /** "Claude Code", "Codex", or the plugin's title. */
  title: string;
  status: LoginStatus;
  url: string | null;
  open: boolean;
  question: LoginQuestion | null;
  code: boolean;
  lines: string[];
  result: string | null;
  startedAt: string;
  /** Goes up with each change: of two states of one sign-in (an answer and a message), the higher is newer. */
  version: number;
}
/** POST /api/logins (201, or 200 with the one already running for that target), GET /api/logins/:id, and the answers to its actions. */
export interface LoginResponse { login: LoginState }
/** POST /api/logins's body: one of the three. `{ google: true }` links a Google account (D0081). */
export type LoginRequest = { agent: AgentKind } | { plugin: string } | { google: true };
/** POST /api/logins/:id/answer's body: the question's id and the answer (a choice's value for a choice). */
export interface LoginAnswerRequest { question: string; value: string }
/** POST /api/logins/:id/code's body: the code the sign-in page showed. */
export interface LoginCodeRequest { code: string }
export const NO_LOGIN = "no such sign-in";
export const LOGIN_OVER = "this sign-in has ended";
export const NO_QUESTION = "the sign-in is not asking that now";
export const NO_CODE = "the sign-in is not waiting for a code";

// ---------- Google accounts (D0081) ----------

/**
 * A Google account linked to the runner (D0081), as the pages see it: never its refresh token or
 * client secret. `scopes`: the Google scopes it has given Cleat, full URLs
 * (https://www.googleapis.com/auth/calendar.readonly). `linkedAt`: when it was last linked (ISO 8601).
 */
export interface GoogleAccount { email: string; scopes: string[]; linkedAt: string }
/**
 * GET /api/accounts/google: the linked accounts, and the scopes Link a Google account asks for (the
 * ones the plugins that are on declare, or every built-in plugin's when none is on). Linking itself is
 * a sign-in: POST /api/logins with `{ google: true }`.
 */
export interface GoogleAccountsResponse { accounts: GoogleAccount[]; scopes: string[] }
/** POST /api/accounts/google/remove's body: the account to forget. */
export interface GoogleRemoveRequest { email: string }
/** Its answer: the accounts left, and whether Google confirmed the revoke (false: offline or refused; it is forgotten all the same). */
export interface GoogleRemoveResponse { accounts: GoogleAccount[]; revoked: boolean }

/** The body of PUT /api/settings: a whole Settings. A port in it is ignored. */
/**
 * agent left out keeps the current one, at the top and on a workspace of the same name; a
 * workspace's `agent: null` clears its own, so it runs on the top-level agent.
 */
export type SettingsRequest = Omit<Settings, "port" | "workspaces"> & {
  port?: number;
  workspaces: { name: string; path: string; permissionMode?: PermissionMode; agent?: AgentKind | null }[];
};
/** The 409 of POST /api/platform/open-screen-recording when no shell on macOS is connected to open it. */
export const NO_MAC_SHELL = "no shell on macOS is connected to open System Settings";
/** POST /api/platform/open-screen-recording's 202: the connected shells were asked. */
export interface SentResponse { sent: true }
/** The 400 of PUT /api/settings: the first bad field as a dotted path ("workspaces.1.path"), and why. */
export interface SettingsErrorResponse { error: string; field: string }

// ---------- Plugins (D0057, docs/plugins.md) ----------

/** The glyphs a plugin's tab can carry (src/web/tool-icons.js draws them, through iconFor in dock-plugins.js). */
export const PLUGIN_ICONS = ["calendar", "search", "people", "mail", "note", "star", "bolt", "globe", "chart", "list", "message", "phone", "link"] as const;
export type PluginIcon = (typeof PLUGIN_ICONS)[number];

/**
 * A picture before a row or a person (D0068): a person's photo, a company's logo. The dock draws
 * `initials` (by default the first letters of the row's title or the person's name) in a round or
 * square shape, and over them the picture once it has loaded. `picture` is a key, 1 to 200
 * characters, that the plugin's picture() is asked for through GET /api/plugins/:id/picture: never
 * a link, so nothing is fetched from elsewhere and the plugin's own sign-in stays in the runner.
 */
export interface PluginAvatar {
  picture?: string;
  /** One or two letters. */
  initials?: string;
  /** "round" (the default) for a person, "square" for a company or a thing. */
  shape?: "round" | "square";
}

/**
 * A glyph with a short count or word beside it (D0070): "✉ 14". `label` says it in words ("14 emails"):
 * the tooltip and what a screen reader reads. `text` is left out for a glyph alone.
 */
export interface PluginBadge {
  icon: PluginIcon;
  text?: string;
  label: string;
}

/** How strong something is, 0 to 4, drawn as four rising bars (D0070); `label` says it in words ("strong"). */
export interface PluginStrength {
  level: 0 | 1 | 2 | 3 | 4;
  label: string;
}

/**
 * One row of a plugin's view. Text only: the dock sets it as text, never as markup. `url` (http or
 * https only) opens in the browser on a click; `task` is a prompt the row's Ask starts a session with.
 */
export interface PluginRow {
  title: string;
  /** A second, muted line. */
  detail?: string;
  /** Small text at the row's right end: a time, a count, a word. */
  meta?: string;
  /** A dot before the title: "accent" (now, live), "muted" (past), "error". */
  tone?: "accent" | "muted" | "error";
  /** A picture before the title (D0068): with one, the tone is a small dot on its corner. */
  avatar?: PluginAvatar;
  /** At the row's right end, before the meta (D0070). */
  strength?: PluginStrength;
  badges?: PluginBadge[];
  url?: string;
  task?: string;
  /**
   * Text the row puts on the clipboard (D0076): a sign-in code, a link. A row with nothing else to do
   * (no `url`, no `more`) copies it on a click or Enter; one with a `url` has a Copy button beside it.
   * Never cut: one longer than 2000 characters is dropped.
   */
  copy?: string;
  /**
   * The row opens in place to its details (D0062): what the plugin's details() is asked for, 1 to 200
   * characters. Only with a details(); its link and Ask are then among the details.
   */
  more?: string;
}

export interface PluginSection {
  title?: string;
  rows: PluginRow[];
  /** Shown when `rows` is empty. */
  empty?: string;
}

/**
 * A labelled line of details. `copy`: with a Copy button for its text. `group` (D0068): a heading
 * over it and the fields right after it with the same group ("Contact", "Career").
 */
export interface PluginField {
  label: string;
  text: string;
  copy?: boolean;
  group?: string;
  /** Drawn before the text (the strength) and after it (the badges), D0070. `text` may then be "". */
  strength?: PluginStrength;
  badges?: PluginBadge[];
}

/** Someone in the details of an event or a row: a participant and their answer, say. */
export interface PluginPerson {
  name: string;
  /** A muted word or two after the name: "accepted", "organizer". */
  detail?: string;
  /** A dot before the name: "accent" (coming), "error" (not coming), "muted" (no word yet). */
  tone?: "accent" | "muted" | "error";
  /** A small picture in the dot's place (D0068). */
  avatar?: PluginAvatar;
  /** At the person's right end (D0070). */
  strength?: PluginStrength;
  badges?: PluginBadge[];
}

/**
 * One event of a timeline (D0060). Its bar shows the title, `meta` and `detail`; a click expands it
 * to the rest. Text only, as everything a plugin gives.
 */
export interface PluginEvent {
  /** Its own in the timeline: an open event stays open when the view is worked out again. */
  id: string;
  title: string;
  /** Instants, as ISO 8601 with an offset or Z. The page draws the part inside the timeline. */
  start: string;
  end: string;
  /** Drawn above the hours, not as a bar among them. */
  allDay?: boolean;
  /** Its time in words. Left out, the page writes start–end in the timeline's zone. */
  meta?: string;
  detail?: string;
  /** "muted": there, but not the person's to attend (declined). Past and now are the page's to tell. */
  tone?: "muted";
  /** What it expands to: labelled lines, people, longer text (its line breaks are kept) and links. */
  fields?: PluginField[];
  people?: PluginPerson[];
  text?: string;
  links?: { label: string; url: string }[];
  /** A prompt: the expanded event then has Ask, as a row does. */
  task?: string;
}

/**
 * What a plugin's details() gives for a row that opens (D0062). Text only. It is asked for each time
 * a row opens, and never kept: not by the runner, and by the page only while the row is open.
 */
export interface PluginDetails {
  fields?: PluginField[];
  /** A line over the people. */
  peopleTitle?: string;
  people?: PluginPerson[];
  /**
   * The group the people are drawn in, after its fields (D0069): "Relationship". Left out, or no field
   * has that group, they come after all the fields.
   */
  peopleGroup?: string;
  text?: string;
  links?: { label: string; url: string }[];
}

/** Events on an hour axis, from `start` to `end` (at most 48 hours apart): a day, drawn as a calendar draws it (D0060). */
export interface PluginTimeline {
  title?: string;
  start: string;
  end: string;
  /** The IANA time zone the hours are written in. Left out, the page's own. */
  timeZone?: string;
  events: PluginEvent[];
  /** Shown when there are no events. */
  empty?: string;
}

/** What a plugin's view() and search() give: a timeline, sections of rows, and an optional line under them. */
export interface PluginView {
  timeline?: PluginTimeline;
  sections: PluginSection[];
  note?: string;
}

/** A plugin as GET /api/plugins lists it. */
export interface PluginInfo {
  /** Its folder's name: lowercase letters, digits and dashes. */
  id: string;
  title: string;
  /** Its one line of what it gives (the definition's `about`, D0091); null when it has none. */
  about: string | null;
  icon: PluginIcon;
  /** Built in (the repo's plugins/ folder), or the person's own (plugins/ beside the config file). */
  builtIn: boolean;
  enabled: boolean;
  /** The Electron accelerator that opens the dock on its tab: the config's, else the plugin's own; null for none. */
  hotkey: string | null;
  /** It has a view (worked out when its tab opens) and/or a search (a find field at the tab's top). */
  view: boolean;
  search: boolean;
  /** It has a details(): its rows with `more` open (D0062). */
  details: boolean;
  /** It has a picture(): its avatars' `picture` keys load (D0068). */
  pictures: boolean;
  /** The find field's placeholder. */
  placeholder: string | null;
  /**
   * Searches as the person types (a cheap search), or only on Enter (one that runs an agent). A live
   * search runs on Enter too, told so (`submitted`), and may keep a slow way for then (D0069).
   */
  live: boolean;
  /** The MCP tools it may call (ctx.tool, ctx.ask), as declared: nothing else runs for it. */
  tools: string[];
  /** It has a login(): Settings offers Connect, and the runner runs it (POST /api/logins, D0077). */
  login: boolean;
  /** Whether it is signed in, as its signedIn() says; null when it has no login or can't tell. */
  signedIn: boolean | null;
  /** The Google scopes it uses through the linked Google accounts (D0081); empty for none. */
  google: string[];
  /** Why it could not be loaded. A plugin with an error is listed, never run. */
  error: string | null;
}

export interface PluginsResponse { plugins: PluginInfo[] }

/**
 * GET /api/plugins/:id/view: the last view worked out and when (null before the first), whether a
 * new one is being worked out now, and the last refresh's error (null when it worked).
 */
export interface PluginViewResponse { view: PluginView | null; at: string | null; loading: boolean; error: string | null }

/**
 * POST /api/plugins/:id/search's body and answer. `submitted`: the person pressed Enter, rather than
 * the field searching as they type (D0069). Left out: false.
 */
export interface PluginSearchRequest { query: string; submitted?: boolean }
export interface PluginSearchResponse { query: string; view: PluginView }

/** POST /api/plugins/:id/details's body (a row's `more`) and answer. */
export interface PluginDetailsRequest { key: string }
export interface PluginDetailsResponse { details: PluginDetails }

/**
 * GET /api/plugins/:id/picture?key=<an avatar's picture> (D0068): the picture's bytes, PNG, JPEG, GIF
 * or WebP, with `cache-control: no-store`; 404 when the plugin has none for that key.
 */

/** PUT /api/plugins/:id: turns it on or off and sets its hotkey (null: none; absent: unchanged). */
export interface PluginSettingsRequest { enabled?: boolean; hotkey?: string | null }

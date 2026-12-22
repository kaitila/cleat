// The shell: Electron's main process, on Windows (the runner in WSL), macOS or Linux (the runner on the
// same machine; what differs per OS is in ./os). It lives in the tray (the menu bar on a Mac), opens the
// pop-up on the global hotkey with the clipboard captured, freezes the screens for a snip on the second
// hotkey, shows the runner's pages in small windows, and keeps the dock at the top of the screen. Its settings (the
// hotkeys, the dock, start on login, the theme) are the runner's: it reads them on a WebSocket and
// applies each change at once.
// Written against Electron 45's electron.d.ts: the clipboard is clipboard.read / write / readText.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, release } from "node:os";
import { dirname, join } from "node:path";
import { app, BrowserWindow, clipboard, ClipboardItem, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, type NativeImage, nativeTheme, net, Notification, screen, session, shell, systemPreferences, Tray } from "electron";
import { dropOldLoginItem } from "./legacy";
import { parseArgs } from "./args";
import { type Capture, captureBody, isPng, saveClip } from "./clip";
import { acceptedState, chatSize, DOCK_AWAY_CHANNEL, DOCK_CHANNEL, DOCK_SIZES, DOCK_CHAT_CHANNEL, DOCK_CHAT_KEY_CHANNEL, DOCK_FIRST_CHANNEL, DOCK_PLUGIN_CHANNEL, DOCK_SETTINGS_CHANNEL, movesDock, DOCK_CHECK_MS, dockStaleRunner, showDockLabel, DOCK_MISSES, DOCK_PRELOAD, DOCK_WATCH_FAR_MS, type DockState, dockBounds, dockFocusable, dockWindow, islandRect, type Notch, pickDock, type Size, takesMouse, toldSize, watchMs } from "./dock";
import { centred, markBitmap, tileBitmap } from "./geometry";
import { APP_ID, autostartEntry, autostartFile, launchAgentFile, launchAgentPlist, loginItem, type LoginResult } from "./login";
import { chatUrl, dockUrl, externalLink, isSettingsLink, promptUrl, sameOrigin, windowTarget } from "./origin";
import { hotkeyNotice, migratedPrefs, releaseBoth, parseRunnerSettings, reconnectMs, type RunnerSettings, SELF_TEST_PREFS, SETTINGS_PATH, SHELL_DEFAULTS, type ShellPrefs, settingsMessage, swapHotkey, withShell } from "./prefs";
import { REPORT_PATH, type ShellReport, shellAction, shellReport, shellSocketUrl } from "./report";
import type { SelfTestResult } from "./result";
import { dropLegacy, hasLegacy, loadSettings, PID_FILE, SETTINGS_FILE, type Settings } from "./settings";
import { acceptedRect, acceptedSender, captureSize, cropPlan, matchSources, SNIP_CAPTURE, SNIP_CLOSE, SNIP_CROP, SNIP_PRELOAD, SELF_TEST_CROP, SNIP_REWARM_MS, SNIP_SHOW_MS, SNIP_VIEW_QUALITY, snipUrl } from "./snip";
import { dockArea, dockNotchOf, dockTransparent, dockWindowOptions, materialOptions, NOTCH_PROBE, parseNotch, windowMaterial, isGnome, keyboardBack, linuxNotices, linuxOzone, opaqueDockBounds, parseLoginSession, runnerDownHint, runnerFromOtherLogin, runnerSpawn, SCREEN_RECORDING_NOTICE, SCREEN_RECORDING_PANE, screenAllowed, shellOs, floatingWindowType, popupWindowType } from "./os";
import { RUNNER_START_MS } from "./wsl";
import { type PluginKey, pluginKeys, pluginsMessage, PLUGINS_PATH } from "./plugin-keys";
import { acceptedFit, fittedHeight, GONE_MS, LET_GO_MS, letGoY, POPUP_ESCAPE, POPUP_FIT, POPUP_HIDE, POPUP_KEEP, POPUP_LEAVE, POPUP_MAX_HEIGHT, POPUP_MIN_HEIGHT, POPUP_PRELOAD, POPUP_SEEN, POPUP_WIDTH, popupBounds, seenTitles } from "./popup";
import { acceptedPick, PICK_FOLDER, runnerPath } from "./folder";

const ICON_SIZE = 32;
/** The tray icon's size in points: the Ledge alone in a Mac's menu bar, its tile in a taskbar or panel. */
const TRAY_POINTS = { mac: 18, other: 16 } as const;
const OS = shellOs();
/** The macOS login session this shell runs in (`id -A`), taken once: a runner from another is replaced (D0073). Null elsewhere. */
const LOGIN_SESSION: Promise<string | null> = OS === "macos" ? ownLoginSession() : Promise.resolve(null);
/** False on a Linux X11 desktop without a compositor: the dock is then an opaque window the island's size. */
const DOCK_TRANSPARENT = dockTransparent(OS);
/** A dock page that has not loaded in this long is given up on, and its window replaced at the next check: a stuck page process must not wedge the dock. */
const DOCK_LOAD_MS = 15_000;
/** How long the island takes to gather back into the notch: a dock loaded for Settings alone closes after it (D0088). */
const DOCK_GATHER_MS = 1000;
/** What an opaque dock (and the snip, before its page draws) shows behind the page. */
const OPAQUE_BACKGROUND = "#0f0f11";
/** The OS material behind the pop-up's page (acrylic, vibrancy or none); the dock and the snip never get one (os.ts windowMaterial). */
const POPUP_MATERIAL = windowMaterial("popup", OS, release(), DOCK_TRANSPARENT);
/** The snip's and the pop-up's kind of window, where it has to be said (os.ts). */
const FLOATING = ((type) => (type ? { type } : {}))(floatingWindowType(OS));
const POPUP_TYPE = ((type) => (type ? { type } : {}))(popupWindowType(OS));
/** How the dock gives the keyboard back as it closes (os.ts). */
const KEYBOARD_BACK = keyboardBack(OS);
const DOCK_MATERIAL = windowMaterial("dock", OS, release(), DOCK_TRANSPARENT);
/** Unlikely to be anyone's shortcut, so the self-test never clashes with a running shell. */
const SELF_TEST_HOTKEY = SELF_TEST_PREFS.hotkey;
const SELF_TEST_SNIP_HOTKEY = SELF_TEST_PREFS.snipHotkey;
/** Pages get no Node and their own sandboxed process. Only the dock, the snip overlays and the pop-up add a preload, each for its own small bridge. */
const WEB_PREFERENCES = { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } as const;

const args = parseArgs(process.argv);
/** The shell's own file: where the runner is. */
let settings: Settings;
/** What the shell applies: the runner's, once it has answered; until then the old file's values or the defaults. */
let prefs: ShellPrefs = { ...SHELL_DEFAULTS, startOnLogin: false };
/** The runner's settings as last received. Null until it has sent them (or when it has no settings API). */
let remote: RunnerSettings | null = null;
let tray: Tray | null = null;
let popup: BrowserWindow | null = null;
let popupOpening = false;
/** Esc is the pop-up page's own for now: it has a list open, which Esc closes before the pop-up. */
let popupOwnsEscape = false;
/** The pop-up's page holds a task not yet started (typed, or on its way to the runner): it is kept as it is until the next opening (D0093). */
let popupKeeps = false;
/** The app is on its way out: a window that closes now is not kept. */
let quitting = false;

type Clip = { kind: "image"; png: Buffer } | { kind: "text"; text: string } | { kind: "empty" };

/** The app's icon (windows, notifications): the Ledge in white on a black tile (D0044). */
function icon() {
  return nativeImage.createFromBitmap(tileBitmap(ICON_SIZE), { width: ICON_SIZE, height: ICON_SIZE });
}

/**
 * The tray's icon, drawn at 1x and 2x. On a Mac, the Ledge alone as a template image: macOS draws it
 * from its alpha in the menu bar's colour. Elsewhere nothing tints it, so it is the app icon's tile,
 * whose black reads on a light taskbar and whose white mark reads on a dark one.
 */
function trayIcon() {
  const mac = OS === "macos";
  const points = mac ? TRAY_POINTS.mac : TRAY_POINTS.other;
  const image = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) {
    const px = points * scaleFactor;
    image.addRepresentation({ scaleFactor, width: px, height: px, buffer: mac ? markBitmap(px) : tileBitmap(px) });
  }
  if (mac) image.setTemplateImage(true);
  return image;
}

/** What the self-test would have shown as notifications: it puts none on the person's screen. */
const noticesShown: string[] = [];

/** The shell's own trouble only (the runner is not running, the hotkey is taken, the desktop may hide the tray). Sessions show in the dock. */
function notify(title: string, body: string): void {
  if (args.selfTest) noticesShown.push(`${title}: ${body}`);
  else if (Notification.isSupported()) new Notification({ title, body, icon: icon() }).show();
  else console.error(`${title}: ${body}`);
}

async function runnerAnswers(): Promise<boolean> {
  return (await runnerHealth()) !== null;
}

/** /health's answer, or null when the runner doesn't answer. */
async function runnerHealth(): Promise<unknown> {
  try {
    const res = await fetch(new URL("/health", settings.runnerUrl), { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    return await res.json().catch(() => ({}));
  } catch {
    return null;
  }
}

/** This process's macOS login session, as `/usr/bin/id -A` gives it, or null. */
function ownLoginSession(): Promise<string | null> {
  return new Promise((resolve) => {
    let out = "";
    const child = spawn("/usr/bin/id", ["-A"], { stdio: ["ignore", "pipe", "ignore"], shell: false, timeout: 2000 });
    child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code === 0 ? parseLoginSession(out) : null));
  });
}

/** Set once the shell has asked `cleat start` to replace a runner from another login: a runner it kept (a turn running) stays until `cleat restart`. */
let askedToReplace = false;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let starting: Promise<boolean> | null = null;

/**
 * True once the runner answers. When it does not, the shell starts it, if `shell install` wrote where
 * it lives (in WSL on Windows, this machine's repo and bun on macOS and Linux), and waits up to ten
 * seconds. Callers at the same moment share one start.
 */
function ensureRunner(): Promise<boolean> {
  starting ??= (async () => {
    const health = await runnerHealth();
    const how = runnerSpawn(OS, settings, process.env.SystemRoot);
    const ours = await LOGIN_SESSION;
    // A runner left from an earlier macOS login can't reach the keychain: `cleat start`, run from this login, replaces it (D0073).
    const replace = health !== null && how !== null && !args.selfTest && !askedToReplace && runnerFromOtherLogin(OS, ours, health);
    if (health !== null && !replace) return true;
    // The self-test never starts a runner: it has its stub, and checks what happens without one.
    if (args.selfTest || !how) return false;
    if (replace) askedToReplace = true;
    // An array of arguments and no shell. windowsHide: wsl.exe is a console program, and no console window may flash.
    // A local runner is a detached child of its own: `cleat start` hands off to the runner and exits, and the runner outlives the shell.
    const child = spawn(how.file, how.args, { stdio: "ignore", windowsHide: true, shell: false, detached: how.detached });
    child.on("error", (e) => console.error("starting the runner failed", e));
    if (how.detached) child.unref();
    const end = Date.now() + RUNNER_START_MS;
    while (Date.now() < end) {
      await sleep(300);
      const now = await runnerHealth();
      // Replacing: done once the runner of this login answers. `start` may keep the old one (a turn running): then it is used as it is.
      if (now !== null && !(replace && runnerFromOtherLogin(OS, ours, now))) return true;
    }
    return replace ? runnerAnswers() : false;
  })()
    .then((up) => {
      // The runner is there, perhaps because the shell just started it: the dock comes with it.
      if (up && !args.selfTest) {
        void showDocks();
        if (snipKeepWarm) void warmSnip();
      }
      return up;
    })
    .finally(() => {
      starting = null;
    });
  return starting;
}

function runnerDown(): void {
  // The self-test checks that no window opens; it does not put a toast on the person's screen.
  if (args.selfTest) return;
  const how = runnerDownHint(OS, runnerSpawn(OS, settings) !== null);
  console.error(`the runner is not running: nothing answers at ${settings.runnerUrl}`);
  notify("Cleat isn't running", how);
}

// --- Start on login ---

/**
 * Where start on login lives, on a Mac or on Linux: a launch agent or an XDG autostart file that runs
 * this Electron on the app folder, as `shell start` does. On Windows, null: Electron's login item.
 */
function loginFile(): { file: string; text: string } | null {
  if (OS === "windows") return null;
  // As `shell start` runs it: Chromium will not start as root with its sandbox (WSL's default user).
  const flags = OS === "linux" && process.getuid?.() === 0 ? ["--no-sandbox"] : [];
  const argv = [...flags, app.getAppPath()];
  return OS === "macos"
    ? { file: launchAgentFile(homedir()), text: launchAgentPlist(process.execPath, argv) }
    : { file: autostartFile(homedir()), text: autostartEntry(process.execPath, argv) };
}

/** The same executable and arguments for setting and for reading: Electron compares them. */
function startsOnLogin(): boolean {
  const login = loginFile();
  if (login) return existsSync(login.file);
  return app.getLoginItemSettings(loginItem(process.execPath, app.getAppPath())).openAtLogin;
}

/** Only the runner's settings (the tray's checkbox and the Settings page write them) and `--login on|off` come here. */
function setStartOnLogin(on: boolean): void {
  const login = loginFile();
  if (!login) return app.setLoginItemSettings({ ...loginItem(process.execPath, app.getAppPath()), openAtLogin: on, name: APP_ID });
  if (!on) return rmSync(login.file, { force: true });
  mkdirSync(dirname(login.file), { recursive: true });
  writeFileSync(login.file, login.text);
}

/**
 * --login on|off|status: does it, tells the runner (when it answers) so its setting agrees and a
 * running shell does not turn it back, writes the outcome, tells a running shell to redraw its menu, and quits.
 */
async function loginCommand(action: "on" | "off" | "status"): Promise<void> {
  let result: LoginResult;
  try {
    if (action !== "status") setStartOnLogin(action === "on");
    result = { openAtLogin: startsOnLogin(), error: null };
  } catch (e) {
    result = { openAtLogin: null, error: e instanceof Error ? e.message : String(e) };
  }
  if (action !== "status" && result.openAtLogin !== null) {
    settings = loadSettings(join(app.getPath("userData"), SETTINGS_FILE));
    const current = await fetchSettings();
    if (current?.shell && current.shell.startOnLogin !== result.openAtLogin) await putSettings(withShell(current, { ...current.shell, startOnLogin: result.openAtLogin }));
  }
  if (args.loginResult) writeFileSync(args.loginResult, JSON.stringify(result));
  // Asking for the lock hands this command line to a running shell: its checkbox follows.
  app.requestSingleInstanceLock();
  app.exit(0);
}

// --- Clipboard ---

async function readClipboard(): Promise<Clip> {
  try {
    for (const item of await clipboard.read()) {
      const type = item.types.includes("image/png") ? "image/png" : item.types.find((t) => t.startsWith("image/"));
      if (!type) continue;
      const data = Buffer.from(await ((await item.getType(type)) as Blob).arrayBuffer());
      const png = isPng(data) ? data : nativeImage.createFromBuffer(data).toPNG();
      if (isPng(png)) return { kind: "image", png };
    }
  } catch (e) {
    console.error("reading the clipboard's image failed", e);
  }
  const text = await clipboard.readText().catch(() => "");
  return text ? { kind: "text", text } : { kind: "empty" };
}

async function writeClipboard(clip: Clip): Promise<void> {
  if (clip.kind === "image") await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(clip.png)], { type: "image/png" }) })]);
  else if (clip.kind === "text") await clipboard.writeText(clip.text);
  else clipboard.clear();
}

/** Reads the clipboard, saves an image as a PNG in the temp folder, and posts the capture to the runner. */
async function captureClipboard(): Promise<{ capture: Capture; posted: boolean }> {
  const clip = await readClipboard();
  const capture: Capture = clip.kind === "image" ? { kind: "image", path: saveClip(join(app.getPath("temp"), "cleat"), clip.png) } : clip;
  let posted = false;
  // Read first, posted once the runner is there: the shell may be starting it.
  if (!(await ensureRunner())) return { capture, posted };
  try {
    const res = await fetch(new URL("/api/clipboard", settings.runnerUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(captureBody(capture)),
      signal: AbortSignal.timeout(3000),
    });
    posted = res.ok;
  } catch (e) {
    console.error("posting the clipboard failed", e);
  }
  return { capture, posted };
}

// --- Windows ---

/** Every page stays on the runner's origin: other navigations are refused, and so are new windows but the shell's own two. */
function guard(): void {
  app.on("web-contents-created", (_event, contents) => {
    const stay = (event: { preventDefault(): void; url: string }) => {
      if (!sameOrigin(event.url, settings.runnerUrl)) event.preventDefault();
    };
    // A link followed in the page to http:, https: or mailto: elsewhere goes to the default browser. A redirect never does.
    contents.on("will-navigate", (event) => {
      if (sameOrigin(event.url, settings.runnerUrl)) {
        // A link to the Settings page followed in any window opens Settings in the island instead (D0088).
        if (isSettingsLink(event.url, settings.runnerUrl)) {
          event.preventDefault();
          void openSettings(undefined, dockOf(contents));
        }
        return;
      }
      event.preventDefault();
      openExternal(event.url);
    });
    contents.on("will-redirect", stay);
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      // A link to the runner's own chat view opens in the chat window, and the dock's link to /prompt opens
      // the pop-up, as the hotkey does. Nothing else opens. The self-test opens them without taking the focus.
      const from = dockOf(contents);
      const target = windowTarget(url, settings.runnerUrl, from !== null);
      if (target?.kind === "chat") void openChat(target.session, from);
      else if (target?.kind === "settings") void openSettings(undefined, from);
      else if (target?.kind === "prompt") args.selfTest ? void openPopup(true) : newTask();
      else openExternal(url);
      return { action: "deny" };
    });
  });
  // Pages may copy to the clipboard; every other permission (camera, location, notifications...) is refused.
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(permission === "clipboard-sanitized-write" && sameOrigin(contents.getURL(), settings.runnerUrl));
  });
}

/** What the self-test would have handed to the default browser: it opens nothing on the person's screen. */
const externalOpened: string[] = [];

/** Hands a link to the default browser when externalLink lets it through; anything else is dropped. */
function openExternal(url: string): void {
  const link = externalLink(url, settings.runnerUrl);
  if (link === null) return;
  if (args.selfTest) externalOpened.push(link);
  else void shell.openExternal(link).catch((e) => console.error("opening a link in the browser failed", e));
}

/**
 * The pop-up is opening: an open dock or its chat is put away (to the pill), so the island does not
 * cover the pop-up. The dock's window sits on a higher level than the pop-up's on a Mac (setDockLevel),
 * and a dock the pointer is still on, or one opened by a key, holds itself open when only the
 * keyboard leaves it. The page decides, it knows its state. A chat the person keeps open (D0110) on
 * another display than the pop-up's covers nothing, and stays.
 */
function dockAway(): void {
  const here = displayUnderCursor();
  for (const d of shownDocks()) {
    if (prefs.chatStaysOpen && d.state === "chat" && d.display !== here) continue;
    d.win?.webContents.send(DOCK_AWAY_CHANNEL);
  }
}

/** The titles of the windows on screen as the pop-up last opened, the front one first (D0131). */
let popupSeen: Promise<string[]> = Promise.resolve([]);

/**
 * The titles of the windows on screen, the front one first, for the pop-up's guess at where a task
 * goes (D0131). Only where the shell may already see the screen: on a Mac with the snip's Screen
 * Recording allowed, never asking for it; not on Wayland, whose portal would ask. They go to the
 * pop-up's page and no further.
 */
async function lookAround(): Promise<string[]> {
  if (!screenAllowed(OS, OS === "macos" ? systemPreferences.getMediaAccessStatus("screen") : "granted")) return [];
  if (OS === "linux" && linuxOzone(process.env) === "wayland") return [];
  try {
    const own = new Set(BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).map((w) => w.getMediaSourceId()));
    const sources = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
    return seenTitles(sources, own);
  } catch (e) {
    console.error("looking at the windows on screen failed", e);
    return [];
  }
}

/** The page's seen(): the titles as it opened, only for the pop-up's own page. */
function onPopupSeen(event: Electron.IpcMainInvokeEvent): Promise<string[]> | string[] {
  return fromPopup(event) ? popupSeen : [];
}

/** Opens the pop-up on the display under the cursor, or focuses it when it is already up. */
async function openPopup(inactive = false): Promise<BrowserWindow | null> {
  dockAway();
  if (popup && popup.isVisible()) {
    popup.focus();
    return popup;
  }
  if (popupOpening) return null;
  popupOpening = true;
  // What was on screen before the pop-up covers any of it; the page asks for it when it wants it.
  popupSeen = lookAround();
  try {
    if (!(await ensureRunner())) {
      runnerDown();
      return null;
    }
    if (!popup) {
      const win = new BrowserWindow({
        ...popupBounds({ x: 0, y: 0 }, POPUP_MIN_HEIGHT, DOCK_TRANSPARENT),
        ...materialOptions(POPUP_MATERIAL, DOCK_TRANSPARENT, OPAQUE_BACKGROUND),
        show: false,
        frame: false,
        // No window shadow, as the dock and the snip: on a see-through window the OS draws it around the
        // shape the page had when it was last traced, so as the card grows a dark rim stands off its edge.
        hasShadow: false,
        maximizable: false,
        minimizable: false,
        fullscreenable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        title: "Cleat",
        ...POPUP_TYPE,
        // Its preload's one function: fit(height), the room its task needs (D0056).
        webPreferences: { ...WEB_PREFERENCES, preload: join(app.getAppPath(), POPUP_PRELOAD) },
      });
      // The window is kept between openings, and a Mac keeps a window on the Space it was first shown
      // on: shown again, it slid the screen back there. On every Space, it opens on the one the person
      // is on, beside a full-screen app too (D0101). The shell is already out of the Dock (app.dock.hide),
      // so the process needs no changing, which would blink its other windows.
      if (OS === "macos") win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      win.on("closed", () => {
        if (popup === win) popup = null;
      });
      // Closed by the OS (Alt+F4) with a task in it, it is only put away.
      win.on("close", (event) => {
        if (popup !== win || !popupKeeps || quitting) return;
        event.preventDefault();
        win.hide();
      });
      // A page that died holds nothing: the next opening loads it again.
      win.webContents.on("render-process-gone", () => {
        if (popup === win) popupKeeps = false;
      });
      // Fixed in size by refusing the drag, not with resizable: false: on this machine (Electron 45, a display
      // scaled to 200%) a frameless window made that way grew a pixel taller every time it was moved.
      win.on("will-resize", (event) => event.preventDefault());
      // The self-test shows the pop-up without focus, so a blur there means nothing.
      // Nor does it once the sheet is letting go: that window takes itself away (onPopupLeave).
      if (!args.selfTest) win.on("blur", () => popup === win && win.hide());
      win.webContents.on("before-input-event", (event, input) => {
        if (input.type === "keyDown" && input.key === "Escape" && popup === win && !popupOwnsEscape) {
          event.preventDefault();
          win.hide();
        }
      });
      popup = win;
      popupKeeps = false;
    }
    const win = popup;
    // A task not yet started is still in the page, in memory only: shown again as it was left, in the
    // size it had, with what came of a start that failed meanwhile. Anything else begins empty.
    const kept = popupKeeps;
    const height = win.getContentBounds().height;
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    // Its top where a fully grown pop-up's would be, centred (D0056): it opens a little above the
    // middle and grows down from there without leaving the display.
    const small = popupBounds(centred(area, POPUP_WIDTH, POPUP_MAX_HEIGHT), POPUP_MIN_HEIGHT, DOCK_TRANSPARENT);
    const bounds = kept ? { ...small, height } : small;
    win.setBounds(bounds);
    // A window moved onto a display with another scale comes out sized by the scale it left: placed
    // again from there, it is right (seen on this machine with a display at 200% beside two at 100%).
    // Its content, not its outer bounds: at 200% those read a pixel taller than what was set.
    if (!sameArea(win.getContentBounds(), bounds)) win.setBounds(bounds);
    // Loaded afresh, so the page starts empty (and small again: it asks to fit as it draws).
    if (!kept) {
      popupOwnsEscape = false;
      await win.loadURL(promptUrl(settings.runnerUrl, DOCK_TRANSPARENT));
      if (win.isDestroyed()) return null;
    }
    if (inactive) win.showInactive();
    else {
      win.show();
      win.focus();
    }
    // Linux: an X window manager may place a window as it maps it, wherever it likes (WSLg's puts it at 0,0). Placed again once shown.
    if (OS === "linux" && !sameArea(win.getContentBounds(), bounds)) win.setBounds(bounds);
    return win;
  } catch (e) {
    console.error("opening the pop-up failed", e);
    popup?.destroy();
    runnerDown();
    return null;
  } finally {
    popupOpening = false;
  }
}

/**
 * The hotkey and "New task": the pop-up, empty, or with the task it was put away with. The clipboard is no longer captured for it (D0056):
 * what is wanted is pasted into the task, at the caret.
 */
function newTask(): void {
  void openPopup();
}

/** The pop-up's window when a message is from its own page: its main frame, on the runner's origin. Null otherwise. */
function fromPopup(event: Pick<Electron.IpcMainEvent, "sender" | "senderFrame">): BrowserWindow | null {
  const win = popup;
  const frame = event.senderFrame;
  const own = win !== null && !win.isDestroyed() && event.sender === win.webContents;
  return acceptedFit({ fromPopup: own, mainFrame: frame !== null && frame.parent === null, url: frame?.url ?? null }, settings.runnerUrl) ? win : null;
}

/**
 * The page's fit(height), through the pop-up's preload (D0056): the window takes a sheet of that
 * height, within its range, keeping its top edge and width. At once: the sheet is already drawn at
 * its new size, and waits for nothing but the room.
 */
function onPopupFit(event: Electron.IpcMainEvent, value: unknown): void {
  const win = fromPopup(event);
  const fitted = fittedHeight(value);
  if (win === null || fitted === null) return;
  const now = win.getContentBounds();
  const { width, height } = popupBounds(now, fitted, DOCK_TRANSPARENT);
  if (now.height === height) return;
  win.setContentBounds({ x: now.x, y: now.y, width, height });
}

/**
 * The page's leave(moves): its task has started and its sheet is letting go (D0093). The window is no
 * longer the pop-up, so the hotkey opens a new one at once; clicks go through it, and it is carried up
 * until the sheet is at the top of the screen, where the notch is. The page closes it when the sheet
 * is gone. `moves` false (reduced motion): it stays where it is and fades.
 */
function onPopupLeave(event: Electron.IpcMainEvent, moves: unknown): void {
  const win = fromPopup(event);
  if (win === null) return;
  popup = null;
  popupKeeps = false;
  win.setIgnoreMouseEvents(true);
  setTimeout(() => {
    if (!win.isDestroyed()) win.destroy();
  }, GONE_MS);
  // Put away while it was starting: there is nothing to see go.
  if (moves !== true || !DOCK_TRANSPARENT || !win.isVisible()) return;
  const from = win.getContentBounds();
  const to = popupBounds(screen.getDisplayMatching(from).workArea, 0, true).y;
  const start = Date.now();
  const step = (): void => {
    if (win.isDestroyed()) return;
    const ms = Date.now() - start;
    // Its whole bounds, not its position: at 125% and 150% a window only moved can change size (as openPopup).
    win.setContentBounds({ ...from, y: letGoY(from.y, to, ms) });
    if (ms < LET_GO_MS) setTimeout(step, 8);
  };
  step();
}

/** The page's ownEscape(on): a list is open in it, and Esc is for that. */
function onPopupEscape(event: Electron.IpcMainEvent, on: unknown): void {
  if (fromPopup(event)) popupOwnsEscape = on === true;
}

/** The page's keep(on): it holds a task not yet started. */
function onPopupKeep(event: Electron.IpcMainEvent, on: unknown): void {
  if (fromPopup(event)) popupKeeps = on === true;
}

/** The page's hide(): a click beside the sheet. */
function onPopupHide(event: Electron.IpcMainEvent): void {
  fromPopup(event)?.hide();
}

/** The sessions the self-test saw the shell hand the dock to grow into the chat with ("" for the page's own pick). */
const chatsInDock: string[] = [];

/**
 * Grows a dock into the chat (D0042), on one session when given its id: the chat is the notch
 * grown large, not a window of its own. False when that dock is not on the screen to grow: the dock
 * is off, or its page is not loaded.
 */
function chatInDock(d: Dock, sessionId?: string): boolean {
  const win = shownWindow(d);
  if (!win) return false;
  if (args.selfTest) chatsInDock.push(sessionId ?? "");
  win.webContents.send(DOCK_CHAT_CHANNEL, sessionId ?? null);
  // A chat kept open (D0110) already shows, perhaps without the keyboard, and its page reports no new state.
  if (d.state === "chat") focusDock(win);
  return true;
}

/** A window's page, as its path ("" when it has none). */
function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

/** The sessions-less presses of the chat's hotkey the self-test saw go to the dock. */
let chatKeysToDock = 0;

/**
 * The chat's hotkey (D0046): the dock grows into the chat, or, showing it already, puts it away (the
 * page decides, it knows its state). With no dock loaded, it opens the chat as the tray's "Open chat"
 * does: in the island, the dock's window loaded for it. With several displays, the dock that shows
 * the chat, else the one on the display under the cursor (dockFor).
 */
function chatKey(): void {
  const win = shownWindow(dockFor("chat"));
  if (win) {
    if (args.selfTest) chatKeysToDock++;
    win.webContents.send(DOCK_CHAT_KEY_CHANNEL);
    return;
  }
  void openChat();
}

/**
 * Opens the chat view, on one session when given its id, in the dock's island, which grows into it
 * (D0084: there is no chat window). With the dock turned off, its window is loaded for the chat alone
 * and closed again once the chat is put away (onDockState). While the first run shows, it stays: the
 * chat opens once setup is done. `from`: the dock whose page asked, which then grows itself.
 */
async function openChat(sessionId?: string, from: Dock | null = null): Promise<void> {
  if (!(await ensureRunner())) return runnerDown();
  await firstNotch();
  const d = dockFor("chat", from);
  if (!d) return;
  if (shownDocks().some((other) => other.firstRun)) return;
  if (!d.loaded) await showDock(d, true);
  if (!chatInDock(d, sessionId)) runnerDown();
}

/** Every section the shell asked the dock to open Settings on ("" for the page's own pick): the self-test reads it. */
const settingsInDock: string[] = [];

/**
 * Opens Settings in the dock's island (D0088): the island grows from the notch into the panel, on a
 * section when given one. There is no Settings window. With the dock turned off, its window is loaded
 * for Settings alone and closed again once Settings is put away (onDockState). False when there is no
 * runner to load it from. `from`: the dock whose page asked, which then grows itself.
 */
async function openSettings(section?: string, from: Dock | null = null): Promise<boolean> {
  if (!(await ensureRunner())) {
    runnerDown();
    return false;
  }
  await firstNotch();
  const d = dockFor("settings", from);
  if (!d) return false;
  if (!d.loaded) await showDock(d, true);
  const win = shownWindow(d);
  if (!win) {
    runnerDown();
    return false;
  }
  if (args.selfTest) settingsInDock.push(section ?? "");
  // Back from System Settings, say: the About section shows what is so now.
  reportShell();
  win.webContents.send(DOCK_SETTINGS_CHANNEL, section ?? null);
  return true;
}

// --- The folder picker: the first run's and Settings' Add workspace (D0079, D0085, D0136) ---

/**
 * The dock page's pickFolder(): the OS's folder dialog, its answer as the runner's path (runnerPath: on
 * Windows, /mnt/c/… or the WSL distribution's own path). Only the dock's own main frame on the runner's
 * origin is answered. A window of its own, not a sheet on the island; the island steps down to the
 * level of other windows meanwhile, so it never covers it.
 */
async function onPickFolder(event: Electron.IpcMainInvokeEvent): Promise<{ path: string } | { error: string } | null> {
  const d = dockOf(event.sender);
  const win = d?.win ?? null;
  const frame = event.senderFrame;
  if (!d || !win || !acceptedPick({ fromDock: true, mainFrame: frame !== null && frame.parent === null, url: frame?.url ?? null }, settings.runnerUrl)) return null;
  win.setAlwaysOnTop(false);
  try {
    const picked = await dialog.showOpenDialog({ title: "Choose a workspace folder", properties: ["openDirectory", "createDirectory"] });
    const first = picked.filePaths[0];
    if (picked.canceled || !first) return null;
    return runnerPath(OS, first, settings.wsl?.distro ?? null);
  } finally {
    if (!win.isDestroyed()) {
      win.setAlwaysOnTop(true);
      setDockLevel(d);
    }
  }
}

/** The tray's menu. */
function trayMenu(): Menu {
  let onLogin = false;
  try {
    onLogin = startsOnLogin();
  } catch (e) {
    console.error("reading start on login failed", e);
  }
  return Menu.buildFromTemplate([
    { label: "New task", click: newTask },
    { label: "Snip", click: () => void snip() },
    { label: "Chat", click: () => void openChat() },
    { label: "Settings…", click: () => void openSettings() },
    { type: "separator" },
    // Both written to the runner, like the Settings page: the change comes back as a 'settings' message and is applied from there.
    { label: showDockLabel(hasNotch()), type: "checkbox", checked: prefs.dock, click: (item) => void changePrefs({ dock: item.checked }) },
    { label: "Start when you log in", type: "checkbox", checked: onLogin, click: (item) => void changePrefs({ startOnLogin: item.checked }) },
    { type: "separator" },
    { label: "Quit", click: () => app.quit() },
  ]);
}

function createTray(): Tray {
  const t = new Tray(trayIcon());
  t.setToolTip("Cleat");
  t.setContextMenu(trayMenu());
  t.on("double-click", () => void openChat());
  return t;
}

// --- Snip ---

/**
 * One overlay: its window, the display it covers, and that display's frozen capture. The capture
 * is a promise the page's getCapture() waits on: the windows are made and loaded ahead of the key,
 * hidden, and the key only captures, hands the images over and shows them.
 */
interface Overlay {
  win: BrowserWindow;
  display: Electron.Display;
  capture: Promise<NativeImage | null>;
  give: (image: NativeImage | null) => void;
  /** The capture as the page shows it, encoded once. */
  view: string | null;
}
/** The overlays, one per display: loaded and hidden while waiting for the key, shown during a snip. Empty when there are none. */
let overlays: Overlay[] = [];
/** True from the key until the overlays close. */
let snipShown = false;
/** The displays the overlays were made for, to know when they no longer fit. */
let overlaysFor = "";
let warming: Promise<boolean> | null = null;
let snipOpening: Promise<SnipOpened | null> | null = null;
/** False in the self-test until it asks: the overlays are made ahead only for a running shell. */
let snipKeepWarm = false;

/** What opening a snip did, for the self-test: its overlays, how long until all were shown, whether every display was captured, and when each part was done. */
interface SnipOpened { overlays: Overlay[]; ms: number; captured: boolean; phases: Record<string, number> }

const displaysKey = (displays: Electron.Display[]) => JSON.stringify(displays.map((d) => [d.id, d.bounds, d.scaleFactor]));

/** Every display at its native resolution, one image each, by display. An image that came back empty is null. */
async function captureDisplays(displays: Electron.Display[]): Promise<(NativeImage | null)[]> {
  const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: captureSize(displays) });
  const which = matchSources(displays.map((d) => d.id), sources.map((s) => s.display_id));
  return which.map((i) => {
    const image = i >= 0 ? sources[i]!.thumbnail : null;
    return image && !image.isEmpty() ? image : null;
  });
}

/** Destroys every overlay window, shown or waiting. */
function dropOverlays(): void {
  const all = overlays;
  overlays = [];
  overlaysFor = "";
  snipShown = false;
  for (const o of all) if (!o.win.isDestroyed()) o.win.destroy();
}

let rewarmTimer: ReturnType<typeof setTimeout> | null = null;

/** Closes the snip: every overlay at once. New ones are made ahead for the next key, a moment later (SNIP_REWARM_MS). */
function closeSnip(): void {
  const wasShown = snipShown;
  dropOverlays();
  if (!wasShown || !snipKeepWarm) return;
  if (rewarmTimer) clearTimeout(rewarmTimer);
  rewarmTimer = setTimeout(() => {
    rewarmTimer = null;
    if (snipKeepWarm && !snipShown && !snipOpening) void warmSnip();
  }, SNIP_REWARM_MS);
}

function overlayWindow(display: Electron.Display): BrowserWindow {
  const win = new BrowserWindow({
    ...display.bounds,
    show: false,
    frame: false,
    hasShadow: false,
    thickFrame: false,
    roundedCorners: false,
    movable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    enableLargerThanScreen: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    // Transparent where a transparent window shows what is under it: closing, the page fades its frozen screen into the live one.
    ...materialOptions("none", DOCK_TRANSPARENT, OPAQUE_BACKGROUND),
    title: "Cleat snip",
    ...FLOATING,
    // Not throttled while hidden: the page waits, loaded, for the key, and must draw at once.
    webPreferences: { ...WEB_PREFERENCES, backgroundThrottling: false, preload: join(app.getAppPath(), SNIP_PRELOAD) },
  });
  // Above the taskbar too.
  win.setAlwaysOnTop(true, "screen-saver");
  win.on("will-resize", (event) => event.preventDefault());
  // One overlay going away (Esc, a crash, the page closing it) takes all of them.
  win.on("closed", () => {
    if (overlays.some((o) => o.win === win)) closeSnip();
  });
  win.webContents.on("render-process-gone", () => closeSnip());
  // Esc closes everything even when the page does not answer.
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "Escape") {
      event.preventDefault();
      closeSnip();
    }
  });
  return win;
}

/**
 * Makes one hidden overlay per display and loads the page in each, unless loaded ones that fit the
 * displays are already there. True when they are ready for the key. Calls at the same moment share one.
 */
function warmSnip(): Promise<boolean> {
  warming ??= (async () => {
    const displays = screen.getAllDisplays();
    if (overlays.length && overlaysFor === displaysKey(displays)) return true;
    if (snipShown) return false;
    dropOverlays();
    const mine = displays.map((display): Overlay => {
      let give: (image: NativeImage | null) => void = () => {};
      const capture = new Promise<NativeImage | null>((resolve) => (give = resolve));
      return { win: overlayWindow(display), display, capture, give, view: null };
    });
    overlays = mine;
    overlaysFor = displaysKey(displays);
    try {
      await Promise.all(mine.map((o) => o.win.loadURL(snipUrl(settings.runnerUrl, DOCK_TRANSPARENT))));
      return overlays === mine;
    } catch (e) {
      // The runner is not there: the key makes them again once it is.
      console.error("loading the snip overlays failed", e);
      if (overlays === mine) dropOverlays();
      return false;
    }
  })().finally(() => {
    warming = null;
  });
  return warming;
}

/** Makes the overlays again for a display added, removed or changed, unless a snip is up. */
function rewarmSnip(): void {
  if (snipShown) return;
  dropOverlays();
  if (snipKeepWarm) void warmSnip();
}

/** Resolves once the page says its frozen image is drawn, or after SNIP_SHOW_MS whatever it says. */
function pageReady(win: BrowserWindow): Promise<unknown> {
  return Promise.race([win.webContents.executeJavaScript("window.snipReady ?? null", true).catch(() => null), sleep(SNIP_SHOW_MS)]);
}

/**
 * The snip hotkey and the tray's Snip: captures every display, then covers each with an overlay
 * showing its own frozen capture, the one under the cursor focused. A second press while it is up
 * focuses it again. `inactive`: without taking the focus (the self-test).
 */
function snip(inactive = false): Promise<SnipOpened | null> {
  if (snipShown && !snipOpening) {
    const under = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const o = overlays.find((x) => x.display.id === under.id) ?? overlays[0];
    if (!inactive && o && !o.win.isDestroyed()) o.win.focus();
    return Promise.resolve(o ? { overlays, ms: 0, captured: true, phases: {} } : null);
  }
  snipOpening ??= openSnip(inactive).finally(() => {
    snipOpening = null;
  });
  return snipOpening;
}

/** System Settings at Screen Recording: from the notice's click, and when the settings page asks (a shell_action). The pane is the shell's own constant. */
function openScreenRecordingPane(): void {
  void shell.openExternal(SCREEN_RECORDING_PANE).catch((e) => console.error("opening System Settings failed", e));
}

/** Says once per start that macOS has not given Screen Recording, with a click that opens its pane. True when the snip can see the screens. */
let screenSaid = false;
function checkScreenAccess(): boolean {
  const ok = screenAllowed(OS, OS === "macos" ? systemPreferences.getMediaAccessStatus("screen") : "granted");
  if (!ok && !screenSaid && !args.selfTest && Notification.isSupported()) {
    screenSaid = true;
    const n = new Notification({ title: SCREEN_RECORDING_NOTICE.title, body: SCREEN_RECORDING_NOTICE.body });
    n.on("click", openScreenRecordingPane);
    n.show();
  }
  reportShell();
  return ok;
}

async function openSnip(inactive: boolean): Promise<SnipOpened | null> {
  // Without Screen Recording the snip still opens: macOS gives the wallpaper, and the notice says why.
  checkScreenAccess();
  const started = performance.now();
  const phases: Record<string, number> = {};
  const mark = (name: string) => (phases[name] = Math.round(performance.now() - started));
  const displays = screen.getAllDisplays();
  // The capture first, before any window of ours is on screen.
  const capturing = captureDisplays(displays)
    .catch((e) => {
      console.error("capturing the screens failed", e);
      return displays.map(() => null);
    })
    .finally(() => mark("captured"));
  const warm = overlays.length > 0 && overlaysFor === displaysKey(displays) && !warming;
  phases.warm = warm ? 1 : 0;
  try {
    // Waiting overlays were loaded from a runner that answered: they show at once, and the runner is
    // checked (and started, if it has gone) meanwhile, by the time the task is sent.
    if (warm) void ensureRunner();
    else {
      if (!(await ensureRunner())) {
        dropOverlays();
        runnerDown();
        return null;
      }
      if (!(await warmSnip())) throw new Error("the overlays did not load");
      mark("loaded");
    }
    const mine = overlays;
    snipShown = true;
    const images = await capturing;
    mine.forEach((o) => o.give(images[displays.findIndex((d) => d.id === o.display.id)] ?? null));
    await Promise.all(mine.map((o) => pageReady(o.win)));
    mark("drawn");
    if (overlays !== mine) return null;
    const under = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    for (const o of mine) {
      if (o.win.isDestroyed()) continue;
      if (inactive || o.display.id !== under.id) o.win.showInactive();
      else {
        o.win.show();
        o.win.focus();
      }
      // Again once shown: on Windows a window placed on a display with another scale can come out sized for the first.
      if (!sameArea(o.win.getContentBounds(), o.display.bounds)) o.win.setContentBounds(o.display.bounds);
      // Over the notch too, also one that is open.
      o.win.moveTop();
    }
    return { overlays: mine, ms: Math.round(performance.now() - started), captured: images.every((image) => image !== null), phases };
  } catch (e) {
    console.error("opening the snip failed", e);
    dropOverlays();
    return null;
  }
}

const sameArea = (a: Electron.Rectangle, b: Electron.Rectangle) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** The overlay a bridge call came from, when the main process answers it: one of the shell's overlay windows, its main frame, on the snip page. */
function overlayOf(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): Overlay | null {
  const o = overlays.find((x) => !x.win.isDestroyed() && x.win.webContents === event.sender) ?? null;
  const frame = event.senderFrame;
  const ok = acceptedSender({ fromOverlay: o !== null, mainFrame: frame !== null && frame.parent === null, url: frame?.url ?? null }, settings.runnerUrl);
  return ok ? o : null;
}

/** getCapture(): the page's own display, frozen, as a data URL, once the key has been pressed. Null when it came back empty or the call is refused. */
async function onSnipCapture(event: Electron.IpcMainInvokeEvent): Promise<string | null> {
  const o = overlayOf(event);
  if (!o) return null;
  const image = await o.capture;
  if (!image) return null;
  o.view ??= `data:image/jpeg;base64,${image.toJPEG(SNIP_VIEW_QUALITY).toString("base64")}`;
  return o.view;
}

/** crop(rect): the selection cut from the full capture at device pixels, saved as %TEMP%\cleat\snip-<time>.png. */
async function onSnipCrop(event: Electron.IpcMainInvokeEvent, value: unknown): Promise<{ path: string } | { error: string }> {
  const o = overlayOf(event);
  if (!o || !snipShown) return { error: "refused" };
  const bounds = o.display.bounds;
  const rect = acceptedRect(value, bounds);
  if (!rect) return { error: "not a rectangle inside the display" };
  const image = await o.capture;
  if (!image) return { error: "nothing was captured" };
  try {
    const plan = cropPlan(rect, bounds, o.display.scaleFactor, image.getSize());
    let cut = image.crop(plan.source);
    const got = cut.getSize();
    if (got.width !== plan.output.width || got.height !== plan.output.height) cut = cut.resize({ ...plan.output, quality: "best" });
    // The one place a snip is written: under the Windows temp folder, named from the clock, never from the page.
    return { path: saveClip(join(app.getPath("temp"), "cleat"), cut.toPNG(), new Date(), "snip") };
  } catch (e) {
    console.error("saving the snip failed", e);
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** close(): every overlay, from any of them, while a snip is up. */
function onSnipClose(event: Electron.IpcMainEvent): void {
  if (overlayOf(event) && snipShown) closeSnip();
}

function snipEvents(): void {
  // The pop-up's one ask (D0056), registered here with the other windows' bridges.
  ipcMain.on(POPUP_FIT, onPopupFit);
  ipcMain.on(POPUP_LEAVE, onPopupLeave);
  ipcMain.on(POPUP_ESCAPE, onPopupEscape);
  ipcMain.on(POPUP_KEEP, onPopupKeep);
  ipcMain.on(POPUP_HIDE, onPopupHide);
  ipcMain.handle(POPUP_SEEN, onPopupSeen);
  ipcMain.handle(SNIP_CAPTURE, onSnipCapture);
  ipcMain.handle(SNIP_CROP, onSnipCrop);
  ipcMain.on(SNIP_CLOSE, onSnipClose);
  // The folder picker of the first run in the island (D0079, D0085).
  ipcMain.handle(PICK_FOLDER, onPickFolder);
  screen.on("display-metrics-changed", rewarmSnip);
  screen.on("display-added", rewarmSnip);
  screen.on("display-removed", rewarmSnip);
}

// --- Dock ---

/**
 * The dock on one display (D0110): its own window, page, state and place, so the pointer on one opens
 * that one alone. There is one for every display, its window made when it is first shown.
 */
interface Dock {
  /** The display it hangs on. Null while its display is gone (parkDock): hidden, its page kept with what is typed in it. */
  display: number | null;
  win: BrowserWindow | null;
  /** True while its page is loaded. */
  loaded: boolean;
  loading: Promise<void> | null;
  /** The HTTP status of its window's last navigation. */
  status: number;
  /** The state its page last reported through setState. Null until it has: not loaded yet, failed, crashed, reloading. */
  state: DockState | null;
  /** Whether its page last said its idle pill shows its wings beside the notch (D0064): then they take the mouse too. */
  wings: boolean;
  /** The size the page told with its state: the pill with its wings (D0093), the first run's step (D0085) or the Settings section (D0088); null in the other states. */
  told: Size | null;
  /** What its window was last told: true, the mouse goes through it. Electron has no getter for this. */
  ignoresMouse: boolean;
  /** True from the page showing Settings or the chat until it puts it away: with the dock off, the window goes then (D0088). */
  panel: boolean;
  /** True while its page shows the first run (D0085). */
  firstRun: boolean;
  /** True once its page was told it may open into the first run: the page keeps that until it loads again. */
  offered: boolean;
  /** The notch it hangs from on its display, as last measured: the display's own or a stand-in (D0037). Null off a Mac. */
  notch: Notch | null;
  /** How large the island grows into the chat on its display (D0042), as last worked out: with the notch, as the window's place and the page's address depend on it. */
  chat: Size;
}

/** Every dock: one for each display, and those whose display is gone. Filled by layoutDocks. */
const docks: Dock[] = [];

const newDock = (): Dock => ({ display: null, win: null, loaded: false, loading: null, status: 0, state: null, wings: false, told: null, ignoresMouse: true, panel: false, firstRun: false, offered: false, notch: null, chat: DOCK_SIZES.chat });

/** The page was told it may open into the first run: once per start of the shell, and again when a page that was showing it loads anew. */
let firstRunOffered = false;
/** Where the cursor is. The self-test puts a made-up one here. */
let dockCursor = (): Electron.Point => screen.getCursorScreenPoint();
let dockWatch: ReturnType<typeof setTimeout> | null = null;

/** The docks that have a display. */
const placedDocks = (): Dock[] => docks.filter((d) => d.display !== null);
/** A dock's window when it is there to be used: its display connected, its page loaded. */
function shownWindow(d: Dock | null): BrowserWindow | null {
  return d && d.display !== null && d.loaded && d.win && !d.win.isDestroyed() ? d.win : null;
}
const shownDocks = (): Dock[] => docks.filter((d) => shownWindow(d) !== null);
/** The dock whose page this is, or null. */
const dockOf = (contents: Electron.WebContents): Dock | null => docks.find((d) => d.win !== null && !d.win.isDestroyed() && d.win.webContents === contents) ?? null;
const displayUnderCursor = (): number => screen.getDisplayNearestPoint(dockCursor()).id;
/** The primary display's dock: the first run opens in it. */
function primaryDock(): Dock | null {
  const { id } = screen.getPrimaryDisplay();
  return docks.find((d) => d.display === id) ?? null;
}
/** Whether any dock hangs from a notch: what the switch for them is called follows it. */
const hasNotch = (): boolean => placedDocks().some((d) => d.notch !== null);

/**
 * The one dock something asked for from outside a dock opens in (a hotkey, the tray, a second launch):
 * the dock whose page asked (`from`), else one already in that state (pickDock), else the one on the
 * display under the cursor, else the primary display's. Null with no display at all.
 */
function dockFor(state: DockState, from: Dock | null = null): Dock | null {
  if (from && shownWindow(from)) return from;
  const placed = placedDocks();
  const at = pickDock(placed.map((d) => ({ display: d.display, state: shownWindow(d) ? d.state : null, focused: shownWindow(d)?.isFocused() ?? false })), state, displayUnderCursor());
  return placed[at] ?? primaryDock() ?? placed[0] ?? null;
}

/** The first measurement, which every load of a dock waits for: its place and its page's address depend on it. */
let notchMeasured: Promise<void> | null = null;

/** Measures the notches and gives every display its dock once, the first time it is asked; later calls wait for that one. A change of display measures again (remeasureNotch). */
function firstNotch(): Promise<void> {
  notchMeasured ??= measureNotches().then((notches) => {
    layoutDocks(notches);
    // "in the notch", or not.
    tray?.setContextMenu(trayMenu());
  });
  return notchMeasured;
}

/**
 * Gives every display its dock, with the notch and the chat's size it has there. One whose display is
 * gone is put by (parkDock); a new display takes one of those before a new one is made. Returns the
 * loaded docks whose page has to load again, for another shape.
 */
function layoutDocks(notches: Map<number, Notch | null>): Dock[] {
  parkGoneDocks();
  const again: Dock[] = [];
  for (const display of screen.getAllDisplays()) {
    let d = docks.find((other) => other.display === display.id);
    const back = !d;
    if (!d) {
      d = docks.find((other) => other.display === null);
      if (!d) docks.push((d = newDock()));
      d.display = display.id;
    }
    const before = JSON.stringify([d.notch, d.chat]);
    d.notch = notches.get(display.id) ?? (OS === "macos" ? dockNotchOf(null, display.bounds) : null);
    d.chat = currentChat(display, d.notch);
    setDockLevel(d);
    placeDock(d);
    // Another display, resolution or scale may also give the chat another size: the page draws it.
    if (JSON.stringify([d.notch, d.chat]) !== before) {
      if (d.loaded) again.push(d);
    } else if (back && shownWindow(d)) {
      // Loaded for Settings or the chat alone, and not showing them: with the dock off it isn't wanted.
      if (!prefs.dock && !d.panel) {
        closeDock(d);
        continue;
      }
      d.win?.showInactive();
      // Once more when shown, as in loadDock.
      placeDock(d);
      settleDock(d);
    }
  }
  return again;
}

/**
 * A dock whose display is gone (unplugged, the lid closed): its window is hidden, not closed, so a reply
 * typed or queued in its page is not lost. It goes to the next display that comes.
 */
function parkDock(d: Dock): void {
  if (d.loaded) d.win?.webContents.send(DOCK_AWAY_CHANNEL);
  d.display = null;
  // The first run, also one put away unfinished, goes on in the dock the primary display has now. This
  // page still holds it, so it loads again before it is shown; what is typed in it is kept over that.
  if (d.offered) firstRunOffered = d.offered = d.firstRun = d.loaded = false;
  if (d.win && !d.win.isDestroyed()) d.win.hide();
}

function parkGoneDocks(): void {
  const there = new Set(screen.getAllDisplays().map((display) => display.id));
  for (const d of placedDocks()) if (!there.has(d.display!)) parkDock(d);
}

/** The chat's size for a display as it is now, from the area its dock hangs in. */
function currentChat(display: Electron.Display, notch: Notch | null): Size {
  return chatSize(dockArea(OS, display.bounds, display.workArea, notch));
}

/**
 * Measures every display's notch through AppKit (os.ts NOTCH_PROBE), by the display's id. On a Mac
 * there is always one: a display without a notch, or a measurement that failed, gets a stand-in (os.ts
 * dockNotchOf, D0037). Empty off a Mac.
 */
async function measureNotches(): Promise<Map<number, Notch | null>> {
  if (OS !== "macos") return new Map();
  // The displays changed while osascript ran (a Space switching, a display waking): the answer may
  // be for how they were, so it is asked again, for the notches and the places to agree.
  for (let tries = 0; ; tries++) {
    const displays = screen.getAllDisplays();
    const key = displaysKey(displays);
    const output = await probeNotches();
    if (displaysKey(screen.getAllDisplays()) === key || tries >= 2) return new Map(displays.map(({ id, bounds }) => [id, dockNotchOf(parseNotch(output, bounds), bounds)]));
  }
}

/** What NOTCH_PROBE prints, or "" when it failed. */
function probeNotches(): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    const child = spawn("osascript", [...NOTCH_PROBE], { stdio: ["ignore", "pipe", "ignore"], shell: false, timeout: 5000 });
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.on("error", (e) => {
      console.error("measuring the notch failed", e);
      resolve("");
    });
    child.on("close", (code) => resolve(code === 0 ? out : ""));
  });
}

/**
 * Where a transparent dock's window is, on its display as it is now: touching the very top edge (the
 * display's bounds, not its work area); on a Mac centred on the notch. Null while its display is gone.
 */
function dockPlace(d: Dock): Electron.Rectangle | null {
  const display = screen.getAllDisplays().find(({ id }) => id === d.display);
  return display ? dockBounds(dockArea(OS, display.bounds, display.workArea, d.notch), d.chat) : null;
}

/**
 * Hanging from a notch, the window sits over the menu bar, so above its level ("status"); the menus
 * that drop from the bar are above that again. Without a notch, the usual always-on-top level.
 */
function setDockLevel(d: Dock): void {
  if (OS === "macos" && d.win && !d.win.isDestroyed()) d.win.setAlwaysOnTop(true, d.notch ? "status" : "floating");
}

/** The window's bounds: its one place, or for an opaque dock the island of the state the page last reported, at the top centre of that place. */
function dockWindowBounds(d: Dock): Electron.Rectangle | null {
  const place = dockPlace(d);
  return DOCK_TRANSPARENT || !place ? place : opaqueDockBounds(place, islandRect(d.state ?? "idle", null, d.chat, false, d.told));
}

/** Puts a dock's window in its place. Called for a change of display, and for an opaque dock's change of state only (fitOpaqueDock). */
function placeDock(d: Dock): void {
  const want = dockWindowBounds(d);
  if (!want || !d.win || d.win.isDestroyed()) return;
  if (!sameArea(d.win.getBounds(), want)) d.win.setBounds(want);
}

/**
 * Linux: a window manager that has just been shown the dock may put it somewhere else (i3 gives it a
 * title bar's room), and takes what is asked before it has looked at the window for nothing. So the
 * place, every workspace and the top are said again a moment after, twice and no more: one that
 * insists on its own place (a panel's room kept free) is left to it.
 */
function settleDock(d: Dock): void {
  if (OS !== "linux") return;
  const win = d.win;
  for (const ms of [40, 300]) {
    setTimeout(() => {
      if (!win || d.win !== win || win.isDestroyed() || !win.isVisible()) return;
      win.setVisibleOnAllWorkspaces(true);
      win.setAlwaysOnTop(true);
      placeDock(d);
    }, ms);
  }
}

/** An opaque dock's window is the island, so it follows the state. A transparent dock is never resized or moved for a state. */
function fitOpaqueDock(d: Dock): void {
  if (!DOCK_TRANSPARENT) placeDock(d);
}

/** Tells the window whether to take the mouse, when that changes. */
function setDockMouse(d: Dock, takes: boolean): void {
  if (d.ignoresMouse === !takes || !d.win) return;
  d.ignoresMouse = !takes;
  // Ignoring, mouse moves are still forwarded to the page, so it sees the pointer arrive and leave.
  if (takes) d.win.setIgnoreMouseEvents(false);
  else d.win.setIgnoreMouseEvents(true, { forward: true });
}

/**
 * Looks at the cursor once: a dock's window takes the mouse only while the cursor is on the island of
 * the state its page last reported, and lets it through everywhere else. Returns how long until the
 * next look: as soon as the dock nearest to the cursor needs it.
 */
function watchDockMouse(): number {
  const cursor = dockCursor();
  return Math.min(DOCK_WATCH_FAR_MS, ...placedDocks().map((d) => watchOneDock(d, cursor)));
}

function watchOneDock(d: Dock, cursor: Electron.Point): number {
  const win = d.win;
  // An opaque dock's window is only the island: the island is found from where the transparent window would be.
  const bounds = !win || win.isDestroyed() ? null : DOCK_TRANSPARENT ? win.getBounds() : dockPlace(d);
  if (!bounds) return DOCK_WATCH_FAR_MS;
  // A page that has reported nothing, or a window that is not shown, takes nothing.
  const state = d.loaded ? d.state : null;
  // Nor does one under a snip: the press there is the snip's.
  setDockMouse(d, !snipShown && takesMouse(bounds, state, cursor, d.notch, d.chat, d.wings, d.told));
  return watchMs(bounds, state, cursor, d.notch, d.chat, d.wings, d.told);
}

/** Looks at the cursor now and again after a while, for as long as the shell runs. */
function watchDockMouseLoop(): void {
  if (dockWatch) clearTimeout(dockWatch);
  let wait = DOCK_WATCH_FAR_MS;
  try {
    wait = watchDockMouse();
  } catch (e) {
    console.error("watching the cursor for the dock failed", e);
  }
  dockWatch = setTimeout(watchDockMouseLoop, wait);
}

/** The page is gone or starting over: no state, so the window lets the mouse through until the page reports one. */
function forgetDockState(d: Dock): void {
  d.state = null;
  d.panel = false;
  d.wings = false;
  d.told = null;
  const win = d.win;
  if (!win || win.isDestroyed()) return;
  fitOpaqueDock(d);
  setDockMouse(d, false);
  const giveBack = win.isFocused();
  if (giveBack && KEYBOARD_BACK === "blur") win.blur();
  if (win.isFocusable()) {
    win.setFocusable(false);
    win.setSkipTaskbar(true);
  }
  if (giveBack && KEYBOARD_BACK !== "blur") giveKeyboardBack(d);
}

/**
 * On a Mac, a window of no size and no colour that takes the keyboard from the dock for a moment
 * and lets it go (giveKeyboardBack). Made the first time it is needed.
 */
let keyboardSink: BrowserWindow | null = null;

/**
 * Gives the keyboard back from the dock to the app the person was in. Electron's blur() on a Mac
 * takes the window off the screen and puts it back (orderOut, orderBack), and any window put back
 * fades in for about 230 ms: the island vanished for that long after every close. So the keyboard
 * goes to the sink first, a non-activating panel too, and the sink is blurred: what fades is
 * nothing. The dock itself is not moved. If the dock somehow still has it, blur() as before.
 */
function giveKeyboardBack(d: Dock): void {
  const win = d.win;
  if (!win) return;
  if (KEYBOARD_BACK === "remap") {
    if (!win.isVisible()) return;
    // Small, and through for the mouse, before it is back: one that comes back under the pointer is
    // given the keyboard again where the focus follows the mouse (i3).
    watchDockMouse();
    win.hide();
    placeDock(d);
    win.showInactive();
    settleDock(d);
    return;
  }
  if (!keyboardSink || keyboardSink.isDestroyed()) {
    const { x, y, height } = screen.getPrimaryDisplay().bounds;
    keyboardSink = new BrowserWindow({ x, y: y + height - 1, width: 1, height: 1, type: "panel", show: false, frame: false, transparent: true, hasShadow: false, opacity: 0, focusable: false, skipTaskbar: true, title: "Cleat keyboard", webPreferences: WEB_PREFERENCES });
    keyboardSink.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    keyboardSink.setIgnoreMouseEvents(true);
  }
  const sink = keyboardSink;
  sink.setFocusable(true);
  sink.showInactive();
  sink.focus();
  sink.blur();
  sink.setFocusable(false);
  sink.hide();
  if (win.isFocused()) {
    win.blur();
    // blur() also sends the window to the back of its level, behind the menu bar's own windows.
    win.moveTop();
  }
}

/** Takes the page's state: where the island is for the mouse, and the keyboard only in "open". The window stays as it is. */
function setDockState(d: Dock, state: DockState, wings = false, told: Size | null = null): void {
  const win = d.win;
  if (!win || win.isDestroyed()) return;
  // The first run's next step or another Settings section, not a new state: the person may be in the
  // browser, signing in, and keeps the keyboard there.
  const resized = (state === "first" || state === "settings") && d.state === state;
  d.state = state;
  d.wings = wings;
  d.told = state === "idle" || state === "first" || state === "settings" ? told : null;
  const focusable = dockFocusable(state);
  // Closing with the keyboard in it: the keyboard goes back to the window below. On a Mac once the
  // dock can't take it any more, through the sink (giveKeyboardBack), so the island stays on the screen.
  const giveBack = !focusable && win.isFocused();
  if (giveBack && KEYBOARD_BACK === "blur") win.blur();
  if (win.isFocusable() !== focusable) {
    win.setFocusable(focusable);
    // On Windows, making a window focusable puts it back in the taskbar.
    win.setSkipTaskbar(true);
  }
  if (giveBack && KEYBOARD_BACK !== "blur") giveKeyboardBack(d);
  // Open, the keyboard is the dock's, so the person types straight into its reply box (the page puts
  // it there). On a Mac the window is a non-activating panel: the app the person was in stays the
  // active one and has the keyboard back when the dock closes.
  // Not one whose display is gone: focus() would put its hidden window on another.
  if (focusable && !resized && d.display !== null) focusDock(win);
  fitOpaqueDock(d);
  // At once, not at the next look: the island just changed under the cursor.
  watchDockMouseLoop();
}

function focusDock(win: BrowserWindow): void {
  if (!win.isFocused()) win.focus();
}

/** This dock off the screen. Its window stays, hidden, for when the runner answers again. */
function hideDock(d: Dock): void {
  d.loaded = false;
  forgetDockState(d);
  if (d.win && !d.win.isDestroyed()) d.win.hide();
}

function closeDock(d: Dock): void {
  d.loaded = false;
  d.state = null;
  d.panel = false;
  d.firstRun = false;
  const win = d.win;
  d.win = null;
  if (win && !win.isDestroyed()) win.destroy();
}

function createDock(d: Dock): BrowserWindow {
  const win = new BrowserWindow({
    ...(dockWindowBounds(d) ?? dockWindow(d.chat)),
    show: false,
    frame: false,
    // No material (DOCK_MATERIAL is "none"): it could not follow the island's rounded shape. The page's translucent fill is the glass.
    ...materialOptions(DOCK_MATERIAL, DOCK_TRANSPARENT, OPAQUE_BACKGROUND),
    hasShadow: false,
    // No thick frame: no shadow, no edges to drag, no square outline around the island.
    thickFrame: false,
    roundedCorners: false,
    movable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    // The kind of window, and whether it can take the keyboard (os.ts).
    ...dockWindowOptions(OS),
    title: "Cleat",
    webPreferences: { ...WEB_PREFERENCES, preload: join(app.getAppPath(), DOCK_PRELOAD) },
  });
  // On a Mac: on every Space, and beside full-screen apps.
  if (OS === "macos") win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  else if (OS === "linux") win.setVisibleOnAllWorkspaces(true);
  d.win = win;
  setDockLevel(d);
  // The default, before any page: every click goes through the window to what is under it.
  d.state = null;
  d.ignoresMouse = true;
  win.setIgnoreMouseEvents(true, { forward: true });
  // Fixed in size by refusing the drag, as the pop-up is (see there for why not resizable: false).
  win.on("will-resize", (event) => event.preventDefault());
  win.on("closed", () => {
    if (d.win === win) {
      d.win = null;
      d.loaded = false;
      d.state = null;
    }
  });
  // Linux: the window manager may hand the closed dock the keyboard, as the last window that had it
  // (the snip goes, or the pop-up): it hands it on. At most once a second, whatever the manager does.
  let handedOn = 0;
  if (OS === "linux") win.on("focus", () => {
    if (d.win !== win || (d.state !== null && dockFocusable(d.state)) || Date.now() - handedOn < 1000) return;
    handedOn = Date.now();
    giveKeyboardBack(d);
  });
  // A page that starts over (a reload, a new load) has reported nothing yet.
  win.webContents.on("did-start-navigation", (details) => {
    if (d.win !== win || !details.isMainFrame || details.isSameDocument) return;
    // The page reloads itself (a newer build) while it shows the first run: it is told again once it is back.
    if (d.loaded && d.firstRun) firstRunOffered = false;
    forgetDockState(d);
  });
  win.webContents.on("did-finish-load", () => {
    if (d.win === win) offerFirstRun();
  });
  win.webContents.on("did-navigate", (_event, _url, code) => {
    d.status = code;
  });
  // The page went away under a shown dock (the runner died, the page reloaded into nothing, its process
  // crashed): an empty transparent window must not stay on screen. -3 is a navigation that was only aborted.
  win.webContents.on("did-fail-load", (_event, code, _text, _url, isMainFrame) => {
    if (isMainFrame && code !== -3 && d.win === win) hideDock(d);
  });
  win.webContents.on("render-process-gone", () => d.win === win && hideDock(d));
  return win;
}

/** True once the stale-runner notification was shown; a dock that loads clears it. */
let staleRunnerSaid = false;

/** True when a dock's window has a page process that died: it is replaced, not loaded into (a load into it can hang). */
function dockCrashed(d: Dock): boolean {
  return d.win !== null && !d.win.isDestroyed() && d.win.webContents.isCrashed();
}

async function loadDock(d: Dock): Promise<void> {
  if (dockCrashed(d)) closeDock(d);
  const win = d.win ?? createDock(d);
  const url = dockUrl(settings.runnerUrl, d.notch, d.chat);
  try {
    // A page that loads starts over: it has no state until it reports one.
    forgetDockState(d);
    d.status = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), DOCK_LOAD_MS);
    });
    const loaded = await Promise.race([win.loadURL(url), late]).finally(() => clearTimeout(timer));
    if (loaded === "late") {
      // Its page process is stuck: the window goes, and the next check starts over in a new one.
      if (d.win === win) closeDock(d);
      throw new Error(`the dock's page did not load in ${DOCK_LOAD_MS / 1000} s`);
    }
    if (win.isDestroyed() || d.win !== win) return;
    // A runner without the page answers 404 with a body, which loads: that is not the dock.
    if (d.status < 200 || d.status >= 300) throw new Error(`${url} answered ${d.status}`);
    // Its display changed while it loaded: the page was told a shape that is no longer its own.
    if (url !== dockUrl(settings.runnerUrl, d.notch, d.chat)) return await loadDock(d);
    d.loaded = true;
    staleRunnerSaid = false;
    // Its display went while it loaded: it waits, hidden, for another (layoutDocks).
    if (d.display === null) {
      if (!prefs.dock) closeDock(d);
      return;
    }
    placeDock(d);
    // Never activated: showing the dock takes nothing from what the person is doing.
    win.showInactive();
    // Once more when shown: on Windows a window made on a display with another scale can come out sized for the first.
    placeDock(d);
    settleDock(d);
    watchDockMouseLoop();
    // It showed the first run, and another display is the primary one now: it goes on there.
    if (d.firstRun && d !== primaryDock()) firstRunOffered = d.firstRun = false;
    offerFirstRun();
  } catch (e) {
    console.error("loading the dock failed", e);
    if (d.win === win) hideDock(d);
    // The runner answers but has no dock: it runs older code than the shell. Said once; the dock's
    // check keeps loading the page every few seconds, so the dock appears once the runner is restarted.
    if (!staleRunnerSaid && !args.selfTest && d.status >= 400 && (await runnerAnswers())) {
      staleRunnerSaid = true;
      const n = dockStaleRunner(OS);
      notify(n.title, n.body);
    }
  }
}

/**
 * Tells the primary display's dock it may open into the first run (D0085); its page asks the runner whether that is
 * due (GET /api/welcome). Once per start of the shell, and again when the page it was showing on loaded
 * anew (another display, a newer build). Never in the self-test.
 */
function offerFirstRun(): void {
  // With the dock off nothing opens, also while its window is up for Settings alone (D0085, D0088).
  const d = primaryDock();
  const win = shownWindow(d);
  if (args.selfTest || !prefs.dock || !d || !win || (firstRunOffered && !d.firstRun)) return;
  firstRunOffered = d.offered = true;
  win.webContents.send(DOCK_FIRST_CHANNEL);
}

/** Loads a dock's page and shows it, unless the setting is off or it is already up. Calls at the same moment share one load. */
function showDock(d: Dock, borrowed = false): Promise<void> {
  if ((!prefs.dock && !borrowed) || d.loaded) return Promise.resolve();
  d.loading ??= loadDock(d).finally(() => {
    d.loading = null;
  });
  return d.loading;
}

/** The dock on every display. Whoever asks first (the start, the runner coming up, the settings), the notches are known before a window is placed and its page loaded. */
async function showDocks(): Promise<void> {
  if (!prefs.dock) return;
  await firstNotch();
  await Promise.all(placedDocks().map((d) => showDock(d)));
}

/** A page's setState, through the preload's bridge. Taken only from a dock's own main frame on the runner's origin, and for that dock alone. */
function onDockState(event: Electron.IpcMainEvent, value: unknown, wings?: unknown, size?: unknown): void {
  const frame = event.senderFrame;
  const d = dockOf(event.sender);
  const state = acceptedState({ fromDock: d !== null, mainFrame: frame !== null && frame.parent === null, url: frame?.url ?? null }, settings.runnerUrl, value);
  if (!d || !state) return;
  // A page that loads says idle first, whatever it showed before: only a page already up puts the first run away.
  if (d.loaded) d.firstRun = state === "first";
  setDockState(d, state, wings === true, toldSize(state, size, d.chat, d.notch));
  if (!d.loaded) return;
  if (state === "settings" || state === "chat") d.panel = true;
  else if (d.panel) {
    d.panel = false;
    // Loaded for Settings or the chat alone, the dock being off: it goes once the island has gathered back.
    if (!prefs.dock) setTimeout(() => {
      if (!prefs.dock && !d.panel) closeDock(d);
    }, DOCK_GATHER_MS);
  }
}

/** Listens for the page's setState and for the displays changing, and starts watching the cursor. */
function dockEvents(): void {
  ipcMain.on(DOCK_CHANNEL, onDockState);
  watchDockMouseLoop();
  // A display added or removed, a new resolution or scale: every dock centred again on its display,
  // a new display given one, one whose display is gone put by, and the notches measured again.
  // One at a time, in order: a burst of changes (a Space switching, a display waking) ends measured once more.
  const displays = () => {
    // At once: the OS moves a gone display's windows onto another, where that one's dock is.
    parkGoneDocks();
    remeasuring = remeasuring.then(remeasureNotch).catch((e) => console.error("placing the dock failed", e));
  };
  // Only a change that can move the dock: not the work area alone, which a menu bar or the Dock
  // hiding and showing changes (a full-screen app, D0037). The dock hangs from the display's edge.
  screen.on("display-metrics-changed", (_event, _display, changed) => {
    if (movesDock(changed)) displays();
  });
  screen.on("display-added", displays);
  screen.on("display-removed", displays);
}

/** The chain of remeasureNotch calls, so two never interleave. */
let remeasuring: Promise<void> = Promise.resolve();

/** Measures the notches again and puts every dock in its place; a notch that came, went or changed loads that dock's page again, for its shape. */
async function remeasureNotch(): Promise<void> {
  for (const d of placedDocks()) placeDock(d);
  await firstNotch();
  const again = layoutDocks(await measureNotches());
  tray?.setContextMenu(trayMenu());
  // With the dock off, one is there for Settings or the chat alone: it goes, rather than come back as a pill.
  for (const d of again) prefs.dock ? (d.loaded = false) : closeDock(d);
  // Those, and a new display's, when the runner is there; else the next check that finds it (checkDock).
  if (await runnerAnswers()) await showDocks();
  // The display that showed the first run may be gone.
  if (!firstRunOffered) offerFirstRun();
}

let dockMisses = 0;

/** One check: is the runner there? Gone (two checks in a row), the docks hide; back, their pages load again and they show. */
async function checkDock(): Promise<void> {
  if (!prefs.dock) return;
  // A page's process died and 'render-process-gone' was not seen (or hiding did not take): it goes now.
  for (const d of docks) if (dockCrashed(d) && d.loaded) hideDock(d);
  if (await runnerAnswers()) {
    dockMisses = 0;
    await showDocks();
  } else if (++dockMisses >= DOCK_MISSES) for (const d of docks) hideDock(d);
}

/** Checks every few seconds. This never starts the runner: the shell's start, the hotkey and the tray do. */
function watchDock(): void {
  const tick = () => void checkDock().catch((e) => console.error("checking the dock failed", e)).finally(() => setTimeout(tick, DOCK_CHECK_MS));
  tick();
}

// --- Settings ---

/** GET /api/settings. Null when the runner does not answer, or has no settings yet (older than the shell). */
async function fetchSettings(): Promise<RunnerSettings | null> {
  try {
    const res = await fetch(new URL(SETTINGS_PATH, settings.runnerUrl), { signal: AbortSignal.timeout(3000) });
    return res.ok ? parseRunnerSettings(await res.json()) : null;
  } catch {
    return null;
  }
}

/** What a person is told when the runner gives no settings, or none that can be read. */
const NOT_ANSWERING = `Cleat isn't answering. ${OS === "windows" ? "In WSL" : "In a terminal"}: cleat up, then try again.`;

/** PUT /api/settings with the whole settings: what the runner stored, or why not. */
async function putSettings(body: RunnerSettings): Promise<{ settings: RunnerSettings } | { error: string }> {
  try {
    const res = await fetch(new URL(SETTINGS_PATH, settings.runnerUrl), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
    const answer = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) {
      const o = (answer ?? {}) as { error?: unknown; field?: unknown };
      return { error: `${typeof o.field === "string" ? `${o.field}: ` : ""}${typeof o.error === "string" ? o.error : `Cleat answered ${res.status}. Try again, or ${OS === "windows" ? "in WSL" : "in a terminal"}: cleat restart`}` };
    }
    const stored = parseRunnerSettings(answer);
    return stored ? { settings: stored } : { error: NOT_ANSWERING };
  } catch (e) {
    console.error(`nothing answered at ${settings.runnerUrl}`, e);
    return { error: NOT_ANSWERING };
  }
}

/** The settings file, which keeps runnerUrl and wsl. */
const settingsFile = () => join(app.getPath("userData"), SETTINGS_FILE);

/** The hotkeys as registered now. Null when none is (not yet, or the first one failed). */
let activeHotkey: string | null = null;
let activeSnipHotkey: string | null = null;
let activeChatHotkey: string | null = null;
/** The last hotkey of each that could not be registered and was said: said once, not at every settings message. */
const hotkeySaid: Record<"hotkey" | "snip hotkey" | "chat hotkey", string | null> = { hotkey: null, "snip hotkey": null, "chat hotkey": null };

/**
 * A hotkey's press, except while Settings in the island has the keyboard (D0088): there the person
 * records shortcuts, and pressing the one they have now must not open the pop-up or the snip over it.
 */
function unlessSettings(press: () => void): () => void {
  return () => {
    if (shownDocks().some((d) => d.state === "settings" && d.win?.isFocused())) return;
    press();
  };
}

/** Registers the three hotkeys of `prefs`. A change moves the shortcut; one that cannot be registered keeps the old one working, and a notification names it. */
function registerHotkeys(): void {
  const ops = (press: () => void) => ({
    register: (accelerator: string) => globalShortcut.register(accelerator, press),
    unregister: (accelerator: string) => globalShortcut.unregister(accelerator),
    isRegistered: (accelerator: string) => globalShortcut.isRegistered(accelerator),
  });
  const one = (which: "hotkey" | "snip hotkey" | "chat hotkey", current: string | null, wanted: string, press: () => void): string | null => {
    const { active, failed } = swapHotkey(current, wanted, ops(press));
    if (!failed) hotkeySaid[which] = null;
    else if (hotkeySaid[which] !== failed) {
      hotkeySaid[which] = failed;
      const n = hotkeyNotice(which, failed, active, OS === "linux" && linuxOzone() === "wayland");
      notify(n.title, n.body);
    }
    return active;
  };
  // One takes another's key as that one moves away (two traded, say): all are let go first, or each would find the other holding it.
  const wanted = { hotkey: prefs.hotkey, snipHotkey: prefs.snipHotkey, chatHotkey: prefs.chatHotkey };
  if (releaseBoth({ hotkey: activeHotkey, snipHotkey: activeSnipHotkey, chatHotkey: activeChatHotkey }, wanted)) {
    for (const held of [activeHotkey, activeSnipHotkey, activeChatHotkey]) if (held) globalShortcut.unregister(held);
    activeHotkey = activeSnipHotkey = activeChatHotkey = null;
  }
  activeHotkey = one("hotkey", activeHotkey, prefs.hotkey, unlessSettings(newTask));
  activeSnipHotkey = one("snip hotkey", activeSnipHotkey, prefs.snipHotkey, unlessSettings(() => void snip()));
  activeChatHotkey = one("chat hotkey", activeChatHotkey, prefs.chatHotkey, unlessSettings(chatKey));
  // The plugins' keys after the shell's own, which they never take.
  registerPluginKeys();
}

// --- The plugins' hotkeys (D0057) ---

/** The runner's plugin list as last read: the hotkeys are registered again from it when the shell's own change. */
let pluginList: unknown[] = [];
/** The plugins' hotkeys registered now. */
let heldPluginKeys: PluginKey[] = [];
/** The accelerators said once as not registered, so a 'plugins' message does not say them again. */
const pluginKeySaid = new Set<string>();

/** A plugin's hotkey: the dock on the display under the cursor opens on its tab (the page decides, as for the chat's key). With no dock, a notice says so. */
function pluginKeyPressed(id: string): void {
  const win = prefs.dock ? shownWindow(dockFor("open")) : null;
  if (win) {
    win.webContents.send(DOCK_PLUGIN_CHANNEL, id);
    return;
  }
  notify("Cleat is put away", `These keys open a plugin at the top of the screen. Turn on "${showDockLabel(hasNotch())}" in Settings, under General.`);
}

/** Registers the plugins' hotkeys from `pluginList`, letting go of the ones held before. One that can't be registered is said once. */
function registerPluginKeys(): void {
  for (const k of heldPluginKeys) globalShortcut.unregister(k.hotkey);
  heldPluginKeys = [];
  const own = [activeHotkey, activeSnipHotkey, activeChatHotkey, prefs.hotkey, prefs.snipHotkey, prefs.chatHotkey].filter((k): k is string => Boolean(k));
  for (const k of pluginKeys(pluginList, own)) {
    let ok = false;
    try {
      ok = globalShortcut.register(k.hotkey, unlessSettings(() => pluginKeyPressed(k.id)));
    } catch {
      // Not an accelerator Electron knows.
    }
    if (ok) {
      heldPluginKeys.push(k);
      pluginKeySaid.delete(k.hotkey);
    } else if (!pluginKeySaid.has(k.hotkey)) {
      pluginKeySaid.add(k.hotkey);
      notify("Cleat: a plugin's keys don't work", `${k.hotkey} (the ${k.id} plugin) is taken by another program, or can't be used. Pick others in Settings, under Plugins.`);
    }
  }
}

/** Takes a new plugin list (from GET /api/plugins or a 'plugins' message). */
function applyPlugins(list: unknown[]): void {
  pluginList = list;
  registerPluginKeys();
}

/** GET /api/plugins, when the shell's socket opens. An older runner has no plugins: nothing to register. */
async function fetchPlugins(): Promise<void> {
  try {
    const res = await fetch(new URL(PLUGINS_PATH, settings.runnerUrl), { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return;
    const body = (await res.json()) as { plugins?: unknown };
    if (Array.isArray(body.plugins)) applyPlugins(body.plugins);
  } catch {
    // The runner is not up: the next open asks again.
  }
}

/** Takes the shell's part of the settings: the hotkeys, the dock, start on login, and the tray drawn again. */
function applyPrefs(next: ShellPrefs): void {
  prefs = next;
  registerHotkeys();
  // At once: on loads the pages and shows them (when the runner answers), off closes the windows.
  if (next.dock) void showDocks();
  // Turned off from Settings in the island: that window stays until Settings is put away (onDockState).
  else for (const d of docks) if (!d.panel) closeDock(d);
  // The self-test only reads start on login: it never changes it on this machine.
  if (!args.selfTest) {
    try {
      if (startsOnLogin() !== next.startOnLogin) setStartOnLogin(next.startOnLogin);
    } catch (e) {
      console.error("changing start on login failed", e);
      notify("Cleat: Start when you log in wasn't changed", `This computer didn't let Cleat change it. ${OS === "windows" ? "In WSL" : "In a terminal"}: cleat shell login ${next.startOnLogin ? "on" : "off"} says why.`);
    }
  }
  tray?.setContextMenu(trayMenu());
  reportShell();
}

let migrating = false;

/** Stores the shell's part in the runner, applies what it stored, and drops the file's old values once the runner has them. */
async function saveShell(current: RunnerSettings, shellPrefs: ShellPrefs): Promise<string | null> {
  const saved = await putSettings(withShell(current, shellPrefs));
  if ("error" in saved) return saved.error;
  if (hasLegacy(settings)) {
    try {
      dropLegacy(settingsFile());
      settings = { ...settings, legacy: {} };
    } catch (e) {
      console.error("rewriting the settings file failed", e);
    }
  }
  applySettings(saved.settings);
  return null;
}

/**
 * The migration, once: the runner has no shell settings yet, so the shell sends its own, the values
 * the person had in its file. Should the runner refuse them (a hotkey it does not take), the defaults.
 */
async function migrate(current: RunnerSettings): Promise<void> {
  if (migrating) return;
  migrating = true;
  try {
    let login = false;
    try {
      login = startsOnLogin();
    } catch (e) {
      console.error("reading start on login failed", e);
    }
    const error = await saveShell(current, migratedPrefs(settings.legacy, login));
    if (error) {
      console.error(`the runner refused the shell's settings (${error}); sending the defaults`);
      const again = await saveShell(current, migratedPrefs({}, login));
      if (again) console.error(`the runner refused the defaults too: ${again}`);
    }
  } finally {
    migrating = false;
  }
}

/** Takes settings from the runner: the theme of the shell's windows, then the shell's part, or the migration when there is none. */
function applySettings(next: RunnerSettings): void {
  remote = next;
  // Window chrome, scrollbars and the pages' prefers-color-scheme follow it.
  nativeTheme.themeSource = next.theme;
  if (next.shell) applyPrefs(next.shell);
  else void migrate(next);
}

/**
 * The tray's checkboxes: the change goes to the runner, as the Settings page's would, and is applied
 * from what it stored. Fresh settings are asked for first, so nothing the page just saved is undone.
 */
async function changePrefs(change: Partial<ShellPrefs>): Promise<void> {
  const current = await fetchSettings();
  let error: string | null;
  if (!current) {
    console.error(`the runner at ${settings.runnerUrl} did not give its settings`);
    error = NOT_ANSWERING;
  } else {
    let login = false;
    try {
      login = startsOnLogin();
    } catch {
      // Only for a runner that has no shell settings yet; the checkbox says what the person wants.
    }
    error = await saveShell(current, { ...(current.shell ?? migratedPrefs(settings.legacy, login)), ...change });
  }
  if (error) notify("Cleat: the setting wasn't changed", error);
  // Drawn again from what is so now, whichever way it went.
  tray?.setContextMenu(trayMenu());
}

let syncSocket: Electron.WebSocket | null = null;

// --- The shell's report, for the settings page's Setup section ---

/** The last report the runner took, as JSON: the same one is not sent again. */
let reportSent: string | null = null;
let reporting = false;
let reportAgain = false;

function currentReport(): ShellReport {
  let login: boolean | null = null;
  try {
    login = startsOnLogin();
  } catch (e) {
    console.error("reading start on login failed", e);
  }
  return shellReport({
    os: OS,
    startOnLogin: login,
    hotkey: { wanted: prefs.hotkey, active: activeHotkey },
    snipHotkey: { wanted: prefs.snipHotkey, active: activeSnipHotkey },
    chatHotkey: { wanted: prefs.chatHotkey, active: activeChatHotkey },
    dockTransparent: DOCK_TRANSPARENT,
    screen: OS === "macos" ? systemPreferences.getMediaAccessStatus("screen") : "granted",
  });
}

/**
 * PUT /api/platform/shell with the shell's side, when it differs from the last one the runner took
 * (or always, with `force`). One at a time; a failure is only logged, and the next change tries again.
 */
function reportShell(force = false): void {
  if (force) reportSent = null;
  if (reporting) {
    reportAgain = true;
    return;
  }
  const body = JSON.stringify(currentReport());
  if (body === reportSent) return;
  reporting = true;
  void fetch(new URL(REPORT_PATH, settings.runnerUrl), { method: "PUT", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(3000) })
    .then((res) => {
      if (res.ok) reportSent = body;
      // An older runner (or the self-test's stub) has no such route: nothing to do about it.
      else if (res.status !== 404) console.error(`the runner refused the shell's report: ${res.status}`);
    })
    .catch(() => {
      // The runner is not up: the socket's next open sends it.
    })
    .finally(() => {
      reporting = false;
      if (reportAgain) {
        reportAgain = false;
        reportShell();
      }
    });
}

/** What the runner asks on the shell's socket, from the settings page. Only the actions shellAction knows get here. */
function doShellAction(action: "open_screen_recording"): void {
  if (action === "open_screen_recording" && OS === "macos") openScreenRecordingPane();
}

/**
 * One WebSocket to the runner's /ws for as long as the shell runs: on every connect it asks for the
 * settings, and it applies each 'settings' message. When it closes (the runner stopped or restarted)
 * it connects again, quietly: one second, then doubling up to fifteen. It never starts the runner.
 */
function syncSettings(): void {
  let attempt = 0;
  const again = () => void setTimeout(connect, reconnectMs(attempt++));
  function connect(): void {
    let ws: Electron.WebSocket;
    try {
      ws = new net.WebSocket(shellSocketUrl(settings.runnerUrl));
    } catch (e) {
      console.error("opening the settings socket failed", e);
      return again();
    }
    syncSocket = ws;
    ws.addEventListener("open", () => {
      attempt = 0;
      // A runner that just started knows nothing of the shell: the report goes again, whatever was sent before.
      void fetchSettings().then((s) => {
        if (s) applySettings(s);
        reportShell(true);
        void fetchPlugins();
      });
    });
    ws.addEventListener("message", (event) => {
      const data = (event as Event & { data?: unknown }).data;
      const s = settingsMessage(data);
      if (s) applySettings(s);
      const action = shellAction(data);
      if (action) doShellAction(action);
      const plugins = pluginsMessage(data);
      if (plugins) applyPlugins(plugins);
    });
    // An error is followed by close: that is where it connects again.
    ws.addEventListener("error", () => {});
    ws.addEventListener("close", () => {
      if (syncSocket === ws) syncSocket = null;
      again();
    });
  }
  connect();
}

// --- Self-test ---

/** The self-test's result as far as it got, and the step it is in: written as they are when it runs out of time. */
let selfTestSoFar: Partial<SelfTestResult> = {};
let selfTestStep = "before the first step";

async function selfTest(): Promise<SelfTestResult> {
  const r: SelfTestResult = {
    hotkeyRegistered: false, trayCreated: false, textCaptured: false, textPosted: false, imageCaptured: false, imagePosted: false,
    imagePath: null, notificationsSupported: false, popupCreated: false, popupWidth: 0, popupHeight: 0, popupUrl: null,
    popupVisible: false, popupOnEverySpace: false, popupCentred: false, foreignNavigationRefused: false, foreignWindowRefused: false, pageClosedPopup: false,
    noWindowWithoutRunner: false, clipboardRestored: false, loginItemRead: false, openAtLogin: null,
    dockOffNoWindow: false, dockCreated: false, dockUrl: null, dockVisible: false, dockBridge: null, primaryDisplay: null,
    dockIgnoresMouseBeforeLoad: false, dockIdleBounds: null, dockIdleFocusable: null, dockIdleFocused: null, dockMouseOnIdleIsland: false,
    dockMouseAwayIgnored: false, dockMouseBelowPillIgnored: false, dockPeekBounds: null, dockPeekFocusable: null, dockMouseOnPeekIsland: false,
    dockOpenBounds: null, dockOpenFocusable: null, dockMouseOnOpenIsland: false, dockOtherValueIgnored: false,
    dockBackBounds: null, dockBackFocusable: null, dockForeignOriginIgnored: false, dockChatBounds: null, dockChatFocusable: null, dockMouseOnChatIsland: false, dockChatSession: null, dockChatNoWindow: false, dockChatKeyToDock: false, dockOpenedPromptUrl: null, dockAwayForPrompt: false,
    dockOtherWindowRefused: false, dockIgnoresMouseUnreported: false, dockIgnoresMouseAfterCrash: false,
    dockHiddenWithoutRunner: false, dockShownAgain: false, docks: [], displayCount: 0,
    snipHotkeyRegistered: false, snipDisplays: null, snipOverlayBounds: null, snipOverlaysShown: false, snipUrl: null, snipMs: null, snipPhases: null,
    snipCaptured: null, snipBridge: null, snipCropRect: null, snipCropPath: null, snipBadRectsRefused: false, snipClosed: false, snipEscClosed: false,
    settingsFileKeys: null, settingsHotkeyRegistered: false, settingsHotkeyChanged: false, settingsInvalidHotkeyKept: false, settingsTakenHotkeyKept: false,
    settingsNotices: [], settingsDockShown: false, settingsDockHidden: false, settingsTheme: null, settingsOpenAtLogin: null,
    settingsInDock: [], settingsDockForSettings: false, settingsNoWindow: false, settingsDockFocusable: null, settingsDockClosedAfter: false,
    externalLinks: [], errors: [],
    os: OS, dockTransparent: DOCK_TRANSPARENT, primaryWorkArea: null, dockNotch: null,
    windowsRelease: OS === "windows" ? release() : null, popupMaterial: POPUP_MATERIAL, dockMaterial: DOCK_MATERIAL, snipMaterial: "none",
    screenAccess: OS === "macos" ? systemPreferences.getMediaAccessStatus("screen") : "granted",
  };
  selfTestSoFar = r;
  const step = async (name: string, run: () => Promise<void>) => {
    selfTestStep = name;
    try {
      await run();
    } catch (e) {
      r.errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  selfTestStep = "reading the clipboard as it was";
  const before = await readClipboard();

  await step("hotkey", async () => {
    r.hotkeyRegistered = globalShortcut.register(SELF_TEST_HOTKEY, () => {}) && globalShortcut.isRegistered(SELF_TEST_HOTKEY);
    globalShortcut.unregister(SELF_TEST_HOTKEY);
  });
  await step("tray", async () => {
    const t = createTray();
    r.trayCreated = !t.isDestroyed();
    t.destroy();
  });
  await step("text", async () => {
    const marker = `cleat self-test ${Date.now()}`;
    await clipboard.writeText(marker);
    const { capture, posted } = await captureClipboard();
    r.textCaptured = capture.kind === "text" && capture.text === marker;
    r.textPosted = posted;
    // Said in full: on a locked desktop, or with another program holding the clipboard, the write does not land.
    if (!r.textCaptured) r.errors.push(`text: the clipboard was given the marker and read back as ${capture.kind === "text" ? `other text (${capture.text.length} characters)` : capture.kind}`);
  });
  await step("image", async () => {
    await writeClipboard({ kind: "image", png: icon().toPNG() });
    const { capture, posted } = await captureClipboard();
    r.imageCaptured = capture.kind === "image";
    if (!r.imageCaptured) r.errors.push(`image: the clipboard was given a PNG and read back as ${capture.kind}`);
    r.imagePath = capture.kind === "image" ? capture.path : null;
    r.imagePosted = posted;
  });
  await step("restore", async () => {
    await writeClipboard(before);
    const after = await readClipboard();
    r.clipboardRestored = after.kind === before.kind && (after.kind !== "text" || after.text === (before as { text: string }).text);
  });
  r.notificationsSupported = Notification.isSupported();
  await step("start on login", async () => {
    // Read only: nothing in the self-test changes it.
    r.openAtLogin = startsOnLogin();
    r.loginItemRead = typeof r.openAtLogin === "boolean";
  });

  await step("popup", async () => {
    const win = await openPopup(true);
    if (!win) throw new Error("the pop-up did not open");
    r.popupCreated = true;
    // The content: at 200% the outer bounds read a pixel taller than the window that was set.
    const bounds = win.getContentBounds();
    r.popupWidth = bounds.width;
    r.popupHeight = bounds.height;
    r.popupUrl = win.webContents.getURL();
    r.popupVisible = win.isVisible();
    r.popupOnEverySpace = OS === "macos" && win.isVisibleOnAllWorkspaces();
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    // Placed as a fully grown pop-up would be centred (D0056): across the middle, its top that one's.
    const middle = popupBounds(centred(area, POPUP_WIDTH, POPUP_MAX_HEIGHT), POPUP_MIN_HEIGHT, DOCK_TRANSPARENT);
    r.popupCentred = Math.abs(bounds.x - middle.x) <= 1 && Math.abs(bounds.y - middle.y) <= 1;

    // localhost is the same stub runner under another origin: it would load if the guard let it.
    const foreign = promptUrl(settings.runnerUrl.replace("127.0.0.1", "localhost"));
    const windows = BrowserWindow.getAllWindows().length;
    // Links elsewhere: http(s) and mailto would go to the browser (the self-test only notes them), the rest nowhere.
    const elsewhere = ["file:///C:/Windows/win.ini", "javascript:void 0", "mailto:someone@example.invalid", "ftp://example.invalid/"];
    await win.webContents.executeJavaScript(`for (const u of ${JSON.stringify(elsewhere)}) window.open(u); window.open(${JSON.stringify(foreign)}); location.href = ${JSON.stringify(foreign)}; 0`, true);
    await sleep(700);
    r.foreignNavigationRefused = win.webContents.getURL() === r.popupUrl;
    r.foreignWindowRefused = BrowserWindow.getAllWindows().length === windows;

    const closed = new Promise<boolean>((resolve) => win.once("closed", () => resolve(true)));
    void win.webContents.executeJavaScript("window.close(); 0", true).catch(() => {});
    r.pageClosedPopup = await Promise.race([closed, sleep(3000).then(() => false)]);
    if (!win.isDestroyed()) win.destroy();
  });
  await step("dock off", async () => {
    // The dock off in the settings: no window at all.
    prefs = { ...prefs, dock: false };
    try {
      await showDocks();
      r.dockOffNoWindow = docks.every((d) => d.win === null) && BrowserWindow.getAllWindows().length === 0;
    } finally {
      prefs = { ...prefs, dock: true };
    }
  });
  await step("dock", async () => {
    // The cursor is made up from here on: the self-test cannot move the real one. The watching is the real loop.
    const display = screen.getPrimaryDisplay().bounds;
    // The notch as the shell measures it at start: the place, the rectangles and the page's address follow it.
    await firstNotch();
    const d = primaryDock();
    if (!d) throw new Error("the primary display has no dock");
    r.dockNotch = d.notch;
    // Where the transparent window is, and the island is found from, for an opaque dock too.
    const windowAt = dockPlace(d);
    if (!windowAt) throw new Error("the dock has no place");
    /** A point on the screen from one inside the dock's window. */
    const spot = (x: number, y: number): Electron.Point => ({ x: windowAt.x + x, y: windowAt.y + y });
    const middle = (state: DockState) => {
      const island = islandRect(state, d.notch, d.chat);
      return spot(Math.floor(island.x + island.width / 2), Math.floor(island.height / 2));
    };
    /** Puts the made-up cursor somewhere and waits for the loop to have looked. Returns whether the window ignores the mouse. */
    const cursorAt = async (point: Electron.Point) => {
      dockCursor = () => point;
      await sleep(DOCK_WATCH_FAR_MS * 3);
      return d.ignoresMouse;
    };
    const away = spot(-400, 700);
    // Below the pill and the peek, inside the window: on the island only when it is open.
    const below = spot(Math.floor(windowAt.width / 2), 200);

    // A window with no page in it yet: the cursor right where the island will be goes through.
    createDock(d);
    r.dockIgnoresMouseBeforeLoad = await cursorAt(middle("idle"));

    await showDock(d);
    const win = d.win;
    if (!win || win.isDestroyed()) throw new Error("the dock was not created");
    r.dockCreated = true;
    r.dockUrl = win.webContents.getURL();
    r.dockVisible = win.isVisible();
    r.primaryDisplay = display;
    r.primaryWorkArea = screen.getPrimaryDisplay().workArea;
    const run = (code: string) => win.webContents.executeJavaScript(code, true);
    r.dockBridge = String(await run("typeof window.cleatDock + ':' + Object.keys(window.cleatDock ?? {}).join(',') + ':' + typeof window.require + ':' + typeof window.process"));
    /** Asks through the page, as the page would, and waits for the shell to take it (or not). */
    const ask = async (state: string, expect: DockState | null) => {
      const before = { state: d.state, focusable: win.isFocusable() };
      await run(`window.cleatDock.setState(${JSON.stringify(state)}); 0`);
      // A refused call changes nothing: there is nothing to wait for but time.
      for (let i = 0; i < (expect ? 30 : 6) && !(expect && d.state === expect); i++) await sleep(100);
      return { bounds: win.getBounds(), focusable: win.isFocusable(), unchanged: d.state === before.state && win.isFocusable() === before.focusable };
    };
    // The stub's page reported "idle" as it loaded.
    for (let i = 0; i < 30 && d.state !== "idle"; i++) await sleep(100);
    r.dockIdleBounds = win.getBounds();
    r.dockIdleFocusable = win.isFocusable();
    r.dockIdleFocused = win.isFocused();
    r.dockMouseOnIdleIsland = !(await cursorAt(middle("idle")));
    r.dockMouseAwayIgnored = await cursorAt(away);
    r.dockMouseBelowPillIgnored = await cursorAt(below);
    const peek = await ask("peek", "peek");
    r.dockPeekBounds = peek.bounds;
    r.dockPeekFocusable = peek.focusable;
    // Still below the peek: ignored. On it: taken.
    r.dockMouseOnPeekIsland = (await cursorAt(below)) && !(await cursorAt(middle("peek")));
    await cursorAt(below);
    const open = await ask("open", "open");
    r.dockOpenBounds = open.bounds;
    r.dockOpenFocusable = open.focusable;
    // The same point, without the cursor moving: on the island now that it is open.
    r.dockMouseOnOpenIsland = !(await cursorAt(below)) && (await cursorAt(away));
    // Another value: refused, still open.
    const other = await ask("huge", null);
    r.dockOtherValueIgnored = other.unchanged && other.focusable;
    // Grown into the chat (D0042): the same window, still focusable, and the cursor far below the open
    // dock's rectangle, inside the chat's, is taken.
    const grown = await ask("chat", "chat");
    r.dockChatBounds = grown.bounds;
    r.dockChatFocusable = grown.focusable;
    const deep = islandRect("chat", d.notch, d.chat);
    r.dockMouseOnChatIsland = !(await cursorAt(spot(Math.floor(deep.x + 8), Math.floor(deep.height - 8))));
    const back = await ask("idle", "idle");
    r.dockBackBounds = back.bounds;
    r.dockBackFocusable = back.focusable;
    // The page is on an origin that is not the runner's: the shell is told its runner is elsewhere
    // (localhost is another origin), so the same page's call now comes from a foreign one.
    const real = settings.runnerUrl;
    settings = { ...settings, runnerUrl: real.replace("127.0.0.1", "localhost") };
    try {
      const foreign = await ask("open", null);
      r.dockForeignOriginIgnored = foreign.unchanged && !foreign.focusable;
    } finally {
      settings = { ...settings, runnerUrl: real };
    }

    // The dock's links: the chat on a session, which the dock itself grows into (no window), the pop-up, and nothing else.
    await run(`window.open(${JSON.stringify(chatUrl(real, "self-test-session"))}); 0`);
    for (let i = 0; i < 40 && chatsInDock.length === 0; i++) await sleep(100);
    r.dockChatSession = chatsInDock[0] ?? null;
    r.dockChatNoWindow = BrowserWindow.getAllWindows().every((w) => w.isDestroyed() || pathOf(w.webContents.getURL()) !== "/");
    // The chat's hotkey (D0046), pressed: it goes to the dock's page, and no window opens.
    chatKey();
    r.dockChatKeyToDock = chatKeysToDock === 1;
    await run(`window.open(${JSON.stringify(promptUrl(real))}); 0`);
    for (let i = 0; i < 40 && !popup?.isVisible(); i++) await sleep(100);
    r.dockOpenedPromptUrl = popup?.webContents.getURL() ?? null;
    // The chat the hotkey grew the dock into above was put away as the pop-up opened (onAway).
    for (let i = 0; i < 40 && d.state !== "idle"; i++) await sleep(100);
    r.dockAwayForPrompt = d.state === "idle";
    popup?.destroy();
    const windows = BrowserWindow.getAllWindows().length;
    await run(`window.open(${JSON.stringify(new URL("/assets/base.css", real).href)}); window.open("https://example.invalid/"); 0`);
    await sleep(500);
    r.dockOtherWindowRefused = BrowserWindow.getAllWindows().length === windows;

    // A page that loads and never reports a state (the stub's /dock?silent): the cursor on the island goes through.
    await cursorAt(middle("idle"));
    await win.loadURL(`${dockUrl(real)}?silent`);
    r.dockIgnoresMouseUnreported = (await cursorAt(middle("idle"))) && d.state === null && !win.isFocusable();
    // The page's process dies: the window hides and ignores the mouse. The next check loads the page again.
    let gone: string | null = null;
    win.webContents.once("render-process-gone", (_event, details) => {
      gone = details.reason;
    });
    win.webContents.forcefullyCrashRenderer();
    for (let i = 0; i < 20 && !win.webContents.isCrashed(); i++) await sleep(100);
    // Under Chromium's sandbox on Linux (a CI runner, not root in WSL) the call can leave the process running:
    // the self-test kills it itself, as a crash would. The shell's part, hiding and replacing the window, is the same.
    if (!win.webContents.isCrashed()) {
      r.dockCrashKilledBySelfTest = true;
      try {
        process.kill(win.webContents.getOSProcessId(), "SIGKILL");
      } catch (e) {
        r.errors.push(`dock: the page's process could not be killed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    for (let i = 0; i < 40 && win.isVisible(); i++) await sleep(100);
    r.dockIgnoresMouseAfterCrash = (await cursorAt(middle("open"))) && !win.isVisible();
    if (!r.dockIgnoresMouseAfterCrash) {
      r.errors.push(`dock: after the crash, 'render-process-gone' ${gone ? `came (${gone})` : "never came"}, isCrashed ${win.webContents.isCrashed()}, visible ${win.isVisible()}, ignoring the mouse ${d.ignoresMouse}`);
    }
    dockCursor = () => away;
    // The crashed window is replaced, not loaded into: from here the dock is a new window.
    await checkDock();
    if (!win.isDestroyed()) r.errors.push("dock: the crashed window was loaded into again, not replaced");
    const current = (): BrowserWindow | null => (d.win && !d.win.isDestroyed() ? d.win : null);

    // The runner goes away (port 9, discard: nothing answers): after two checks the dock is hidden, not left
    // empty on screen. It answers again: the next check loads the page and shows the dock, idle.
    settings = { ...settings, runnerUrl: "http://127.0.0.1:9" };
    try {
      await checkDock();
      const afterOne = current()?.isVisible() ?? false;
      await checkDock();
      r.dockHiddenWithoutRunner = afterOne && !(current()?.isVisible() ?? false);
    } finally {
      settings = { ...settings, runnerUrl: real };
    }
    await checkDock();
    const again = current();
    r.dockShownAgain = again !== null && again.isVisible() && again.webContents.getURL() === r.dockUrl && !again.isFocusable();
    // Every display has its own (D0110): the cursor on one's island is taken by that one alone, and one opened leaves the others closed.
    r.docks = [];
    for (const one of placedDocks()) {
      const screenOf = screen.getAllDisplays().find(({ id }) => id === one.display);
      const place = dockPlace(one);
      if (!screenOf || !place) throw new Error("a dock has no display");
      const island = islandRect("idle", one.notch, one.chat);
      dockCursor = () => ({ x: Math.floor(place.x + island.x + island.width / 2), y: place.y + Math.floor(island.height / 2) });
      await sleep(DOCK_WATCH_FAR_MS * 3);
      const taken = placedDocks().filter((other) => !other.ignoresMouse).map((other) => other.display!);
      await one.win?.webContents.executeJavaScript('window.cleatDock.setState("open"); 0', true);
      for (let i = 0; i < 30 && one.state !== "open"; i++) await sleep(100);
      const opened = placedDocks().filter((other) => other.state === "open").map((other) => other.display!);
      await one.win?.webContents.executeJavaScript('window.cleatDock.setState("idle"); 0', true);
      for (let i = 0; i < 30 && one.state !== "idle"; i++) await sleep(100);
      r.docks.push({ display: screenOf.id, area: screenOf.bounds, workArea: screenOf.workArea, notch: one.notch, visible: one.win?.isVisible() ?? false, bounds: one.win?.getBounds() ?? null, taken, opened });
    }
    r.displayCount = screen.getAllDisplays().length;
    docks.forEach(closeDock);
    dockCursor = () => screen.getCursorScreenPoint();
  });
  await step("no runner", async () => {
    const real = settings.runnerUrl;
    // Port 9 (discard): nothing answers /health there.
    settings = { ...settings, runnerUrl: "http://127.0.0.1:9" };
    try {
      // Not counting the Mac's keyboard sink: a hidden window of no size, made when the dock gave the keyboard back (after "chat", D0042).
      r.noWindowWithoutRunner = (await openPopup(true)) === null && BrowserWindow.getAllWindows().filter((w) => w !== keyboardSink).length === 0;
    } finally {
      settings = { ...settings, runnerUrl: real };
    }
  });
  await step("snip", async () => {
    r.snipHotkeyRegistered = globalShortcut.register(SELF_TEST_SNIP_HOTKEY, () => {}) && globalShortcut.isRegistered(SELF_TEST_SNIP_HOTKEY);
    globalShortcut.unregister(SELF_TEST_SNIP_HOTKEY);
    // As a running shell does: the overlays made and loaded ahead, so the key only captures and shows.
    snipKeepWarm = true;
    if (!(await warmSnip())) throw new Error("the snip overlays did not load");
    const opened = await snip(true);
    if (!opened) throw new Error("the snip did not open");
    r.snipMs = opened.ms;
    r.snipPhases = opened.phases;
    r.snipCaptured = opened.captured;
    r.snipDisplays = opened.overlays.map((o) => ({ bounds: o.display.bounds, scaleFactor: o.display.scaleFactor }));
    r.snipOverlayBounds = opened.overlays.map((o) => o.win.getContentBounds());
    r.snipOverlaysShown = opened.overlays.length > 0 && opened.overlays.every((o) => o.win.isVisible() && o.win.isAlwaysOnTop());
    const first = opened.overlays[0]!;
    r.snipUrl = first.win.webContents.getURL();
    const run = (code: string) => first.win.webContents.executeJavaScript(code, true);
    r.snipBridge = String(await run("typeof window.cleatSnip + ':' + Object.keys(window.cleatSnip ?? {}).sort().join(',') + ':' + typeof window.require + ':' + typeof window.process"));
    // A known rectangle: the PNG's size is checked in WSL.
    const { width, height } = first.display.bounds;
    r.snipCropRect = SELF_TEST_CROP;
    if (opened.captured) r.snipCropPath = String(await run(`window.cleatSnip.crop(${JSON.stringify(r.snipCropRect)})`));
    // Anything but a rectangle of finite numbers inside the display is refused, whatever the capture.
    const bad = [
      "{ x: -1, y: 0, width: 10, height: 10 }", `{ x: 0, y: 0, width: ${width + 1}, height: 10 }`, `{ x: 0, y: ${height - 5}, width: 10, height: 10 }`,
      "{ x: NaN, y: 0, width: 10, height: 10 }", "{ x: 0, y: 0, width: Infinity, height: 10 }", '{ x: "0", y: 0, width: 10, height: 10 }',
      "{ x: 0, y: 0, width: 0.5, height: 10 }", "{ x: 0, y: 0, width: 10, height: 10, path: 'C:/x.png' }", "null", "[0, 0, 10, 10]", "'C:/Windows/x.png'",
    ];
    const answers = await run(`Promise.all([${bad.join(", ")}].map((rect) => window.cleatSnip.crop(rect).then(() => "saved", () => "refused")))`);
    r.snipBadRectsRefused = Array.isArray(answers) && answers.length === bad.length && answers.every((a) => a === "refused");
    // The page's close() takes every overlay.
    void run("window.cleatSnip.close(); 0").catch(() => {});
    for (let i = 0; i < 30 && opened.overlays.some((o) => !o.win.isDestroyed()); i++) await sleep(100);
    // New overlays are made a moment later for the next key, hidden: the ones that were up are gone.
    r.snipClosed = !snipShown && opened.overlays.every((o) => o.win.isDestroyed()) && overlays.every((o) => !o.win.isVisible());
    // Esc, as a key the window receives.
    const again = await snip(true);
    if (!again) throw new Error("the snip did not open a second time");
    again.overlays[0]!.win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    for (let i = 0; i < 30 && again.overlays.some((o) => !o.win.isDestroyed()); i++) await sleep(100);
    r.snipEscClosed = !snipShown && again.overlays.every((o) => o.win.isDestroyed());
    snipKeepWarm = false;
    await warming;
    dropOverlays();
  });
  await step("settings", async () => {
    const until = async (done: () => boolean, ms = 5000) => {
      for (let waited = 0; !done() && waited < ms; waited += 100) await sleep(100);
      return done();
    };
    /** Changes the settings as the Settings page does: GET, change, PUT. The shell hears of it only through the socket. */
    const asPage = async (change: (s: RunnerSettings) => RunnerSettings) => {
      const url = new URL(SETTINGS_PATH, settings.runnerUrl);
      const current = parseRunnerSettings(await (await fetch(url)).json());
      if (!current) throw new Error("the stub runner's settings are not settings");
      const res = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(change(current)) });
      if (!res.ok) throw new Error(`the stub runner answered ${res.status} to a PUT`);
    };
    const shellPart = (s: RunnerSettings) => s.shell ?? (() => { throw new Error("the stub runner has no shell settings"); })();

    // A file as an older shell wrote it, with the self-test's own hotkeys and the dock off. The stub runner has no shell settings yet.
    const file = settingsFile();
    // The chat's hotkey too, though no older shell wrote one: the self-test must not register the default a running shell holds.
    writeFileSync(file, JSON.stringify({ runnerUrl: settings.runnerUrl, hotkey: SELF_TEST_HOTKEY, snipHotkey: SELF_TEST_SNIP_HOTKEY, chatHotkey: SELF_TEST_PREFS.chatHotkey, dock: false }, null, 2));
    settings = { ...loadSettings(file), runnerUrl: settings.runnerUrl };
    prefs = { ...SHELL_DEFAULTS, ...settings.legacy, startOnLogin: false };
    // As at the shell's start.
    registerHotkeys();
    syncSettings();
    // The migration: the file's values go to the runner, come back as its settings, and the file keeps its two keys.
    await until(() => remote?.shell != null && !hasLegacy(settings));
    r.settingsFileKeys = existsSync(file) ? Object.keys(JSON.parse(readFileSync(file, "utf8")) as object).sort() : null;
    r.settingsHotkeyRegistered = activeHotkey === SELF_TEST_HOTKEY && globalShortcut.isRegistered(SELF_TEST_HOTKEY) && globalShortcut.isRegistered(SELF_TEST_SNIP_HOTKEY)
      && activeChatHotkey === SELF_TEST_PREFS.chatHotkey && globalShortcut.isRegistered(SELF_TEST_PREFS.chatHotkey);

    // A new hotkey: registered without a restart, and the old one released.
    await asPage((s) => withShell(s, { ...shellPart(s), hotkey: SELF_TEST_PREFS.changed }));
    r.settingsHotkeyChanged = (await until(() => activeHotkey === SELF_TEST_PREFS.changed))
      && globalShortcut.isRegistered(SELF_TEST_PREFS.changed) && !globalShortcut.isRegistered(SELF_TEST_HOTKEY);
    // One that is not an accelerator, and one that is taken (the snip hotkey holds it): the last one keeps working, and a notice names each.
    const said = noticesShown.length;
    await asPage((s) => withShell(s, { ...shellPart(s), hotkey: SELF_TEST_PREFS.invalid }));
    r.settingsInvalidHotkeyKept = (await until(() => prefs.hotkey === SELF_TEST_PREFS.invalid)) && activeHotkey === SELF_TEST_PREFS.changed && globalShortcut.isRegistered(SELF_TEST_PREFS.changed);
    await asPage((s) => withShell(s, { ...shellPart(s), hotkey: SELF_TEST_SNIP_HOTKEY }));
    r.settingsTakenHotkeyKept = (await until(() => prefs.hotkey === SELF_TEST_SNIP_HOTKEY)) && activeHotkey === SELF_TEST_PREFS.changed
      && globalShortcut.isRegistered(SELF_TEST_PREFS.changed) && activeSnipHotkey === SELF_TEST_SNIP_HOTKEY;
    r.settingsNotices = noticesShown.slice(said);

    // The dock: on through the tray's checkbox (which writes to the runner), off from the page. Each at once.
    await changePrefs({ dock: true });
    r.settingsDockShown = await until(() => placedDocks().length > 0 && placedDocks().every((d) => shownWindow(d)?.isVisible()));
    await asPage((s) => withShell(s, { ...shellPart(s), dock: false }));
    r.settingsDockHidden = await until(() => docks.every((d) => d.win === null) && !prefs.dock);

    // The theme of the shell's windows, then back.
    await asPage((s) => ({ ...s, theme: "dark" }));
    await until(() => nativeTheme.themeSource === "dark");
    r.settingsTheme = nativeTheme.themeSource;
    await asPage((s) => ({ ...s, theme: "system" }));
    await until(() => nativeTheme.themeSource === "system");
    // Read again after all that: still what it was. The self-test never changes it.
    r.settingsOpenAtLogin = startsOnLogin();

    // Settings is in the island (D0088). The dock is off now, so its window is loaded for Settings alone.
    const noSettingsWindow = () => BrowserWindow.getAllWindows().every((w) => w.isDestroyed() || !isSettingsLink(w.webContents.getURL(), settings.runnerUrl));
    if (!(await openSettings())) throw new Error("Settings did not open in the dock");
    // One dock's window, whatever the displays.
    const loaded = shownDocks();
    const shown = loaded[0]?.win ?? null;
    r.settingsDockForSettings = !prefs.dock && loaded.length === 1 && shown !== null && shown.isVisible();
    if (!shown || shown.isDestroyed()) throw new Error("the dock's window was not there for Settings");
    // The stub's dock page says what the real one would: Settings, at a section's size, then put away.
    await shown.webContents.executeJavaScript('window.cleatDock.setState("settings", false, { width: 520, height: 320 }); 0', true);
    if (await until(() => loaded[0]?.state === "settings")) r.settingsDockFocusable = shown.isFocusable();
    await shown.webContents.executeJavaScript('window.cleatDock.setState("idle", false); 0', true);
    r.settingsDockClosedAfter = await until(() => docks.every((d) => d.win === null) && shown.isDestroyed());
    // A page's link to /settings opens it in the island too.
    const linked = primaryDock();
    if (linked) await showDock(linked, true);
    const page = shownWindow(linked);
    if (!page) throw new Error("the dock did not load for the link");
    await page.webContents.executeJavaScript(`window.open(${JSON.stringify(new URL("/settings", settings.runnerUrl).href)}); 0`, true);
    await until(() => settingsInDock.length >= 2);
    r.settingsInDock = [...settingsInDock];
    r.settingsNoWindow = noSettingsWindow();
    docks.forEach(closeDock);
    syncSocket?.close();
    globalShortcut.unregisterAll();
  });
  r.externalLinks = [...externalOpened];
  return r;
}

// --- Start ---

function start(): void {
  settings = loadSettings(settingsFile());
  if (args.runnerUrl) settings = { ...settings, runnerUrl: new URL(args.runnerUrl).origin };
  // Until the runner sends its settings: the file's old values, if it still has them, or the defaults.
  prefs = { ...SHELL_DEFAULTS, ...settings.legacy, startOnLogin: false };
  Menu.setApplicationMenu(null);
  guard();
  dockEvents();
  snipEvents();

  if (args.selfTest) {
    const file = args.selfTest;
    const done = (result: Partial<SelfTestResult>) => {
      writeFileSync(file, JSON.stringify(result, null, 2));
      app.exit(0);
    };
    setTimeout(() => done({ ...selfTestSoFar, errors: [...(selfTestSoFar.errors ?? []), `the self-test did not finish in 90 seconds: it was at "${selfTestStep}"`] }), 90_000);
    void selfTest().then(done, (e) => done({ errors: [String(e)] }));
    return;
  }
  // The login item from before the rename (legacy.ts); the new one follows the runner's settings.
  if (OS === "windows") dropOldLoginItem(app, process.execPath);
  // For `up`, which waits for this process to end before it installs a new bundle over it.
  const pidFile = join(app.getPath("userData"), PID_FILE);
  try {
    writeFileSync(pidFile, String(process.pid));
    app.on("will-quit", () => rmSync(pidFile, { force: true }));
  } catch (e) {
    console.error("writing the pid file failed", e);
  }

  tray = createTray();
  snipKeepWarm = true;
  registerHotkeys();
  if (OS === "macos") checkScreenAccess();
  if (OS === "linux") void sayLinuxNotices();
  // The runner's settings, at once and at every change; the hotkeys above move if they differ.
  syncSettings();
  // The runner is started here when it is not up: after a login, nobody has started it yet.
  if (args.session) void openChat(args.session);
  else if (args.prompt)
    void ensureRunner().then((up) => {
      if (up) void openPopup();
      else runnerDown();
    });
  else void ensureRunner().then((up) => (up ? undefined : runnerDown()));
  watchDock();
}

/** What may not work on this Linux desktop (no tray icon on GNOME without AppIndicator, hotkeys under Wayland), said once at start. */
async function sayLinuxNotices(): Promise<void> {
  // gnome-extensions answers what is enabled; when it is missing or fails, nothing is said about the tray.
  const enabled = isGnome()
    ? await new Promise<string | null>((resolve) => {
        // An array of arguments and no shell, as the runner's start.
        const child = spawn("gnome-extensions", ["list", "--enabled"], { stdio: ["ignore", "pipe", "ignore"], shell: false, timeout: 3000 });
        let out = "";
        child.stdout?.on("data", (chunk) => (out += String(chunk)));
        child.on("error", () => resolve(null));
        child.on("close", (code) => resolve(code === 0 ? out : null));
      })
    : null;
  for (const n of linuxNotices(process.env, enabled)) notify(n.title, n.body);
}

/** False for a second copy (the running shell has been handed this command line) and for --quit with no shell running. */
function shouldRun(): boolean {
  if (args.selfTest) {
    // Its own user data, and no single-instance lock: it runs beside a running shell without touching it.
    app.setPath("userData", join(app.getPath("temp"), "cleat", "self-test-data"));
    return true;
  }
  return app.requestSingleInstanceLock() && !args.quit;
}

// Linux with an X display (XWayland on a Wayland desktop included): X11, where global shortcuts, window
// placement and always-on-top work. Without DISPLAY, Electron's own choice (Wayland). Set before ready.
if (OS === "linux" && linuxOzone() === "x11" && !app.commandLine.hasSwitch("ozone-platform")) app.commandLine.appendSwitch("ozone-platform", "x11");

if (args.login) {
  // Before the single-instance lock: this works beside a running shell. The app id names the login item.
  const action = args.login;
  app.setAppUserModelId(APP_ID);
  void app.whenReady().then(() => loginCommand(action)).catch((e) => {
    console.error("--login failed", e);
    app.exit(1);
  });
} else if (!shouldRun()) {
  app.exit(0);
} else {
  // Windows notifications need an app id, and the login item is named after it.
  app.setAppUserModelId(APP_ID);
  // On a Mac the shell lives in the menu bar only: no Dock icon, and no app switcher entry.
  if (OS === "macos") app.dock?.hide();
  // The shell stays in the tray when its windows close.
  app.on("window-all-closed", () => {});
  app.on("will-quit", () => globalShortcut.unregisterAll());
  app.on("before-quit", () => {
    quitting = true;
    tray?.destroy();
  });
  app.on("second-instance", (_event, argv) => {
    const second = parseArgs(argv);
    if (second.quit) app.quit();
    // `--login on|off` from the command line: the checkbox is drawn again.
    else if (second.login) {
      tray?.setContextMenu(trayMenu());
      reportShell();
    }
    else if (second.prompt) void openPopup();
    else void openChat(second.session);
  });
  void app.whenReady().then(start);
}

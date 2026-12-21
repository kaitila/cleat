// Settings in the dock's island (D0088): its files are served, its pure logic (shortcuts from key
// presses, keycaps, the PUT body, where a 400's field points, a sign-in's row) does what it relies on,
// and its markup in dock.html has every section and field the contract has. In a browser: settings-ui.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { linkNote, loginRow, ownLogins, pluginAccountLine, scopeWords } from "../../src/web/settings-accounts.js";
import { SETTINGS_SECTIONS, settingsSection } from "../../src/web/dock-state.js";
import { agentLines, fieldKeys, isDraft, isHeld, keycaps, keyOf, move, putBody, recordKey, refusedRow, refusedSetting, setupLines, usedAgents } from "../../src/web/settings-model.js";
import type { AgentsResponse, AgentStatus, LoginState, PlatformResponse, ShellReport } from "../../src/shared/protocol";
import { testRunner } from "../runner/helpers";

const WEB = join(import.meta.dir, "..", "..", "src", "web");
/** The dock's page, which has Settings' layer and its rows' templates; `html` is the layer alone. */
const dock = readFileSync(join(WEB, "dock.html"), "utf8");
const html = dock.slice(dock.indexOf('<section id="settings"'), dock.indexOf("</section>\n\n    <!-- The chat"));

describe("recording a shortcut", () => {
  test("letters, digits, function keys, arrows and punctuation are Electron's names", () => {
    expect(["KeyA", "Digit7", "F5", "F24", "Space", "ArrowUp", "Minus", "Numpad3", "Slash"].map(keyOf)).toEqual(["A", "7", "F5", "F24", "Space", "Up", "-", "num3", "/"]);
    expect(["ControlLeft", "AltRight", "ShiftLeft", "MetaLeft", "F25", "IntlBackslash", ""].map(keyOf)).toEqual([null, null, null, null, null, null, null]);
  });

  test("a key with modifiers is an accelerator, the modifiers in Electron's order", () => {
    expect(recordKey({ code: "Space", ctrlKey: true, altKey: true })).toEqual({ accelerator: "Control+Alt+Space" });
    expect(recordKey({ code: "KeyS", metaKey: true, shiftKey: true, ctrlKey: true })).toEqual({ accelerator: "Control+Shift+Super+S" });
    expect(recordKey({ code: "F9", altKey: true })).toEqual({ accelerator: "Alt+F9" });
  });

  test("modifiers alone wait, Esc alone cancels, and a key without Ctrl, Alt or Win is refused", () => {
    expect(recordKey({ code: "ControlLeft", ctrlKey: true })).toEqual({ pending: true });
    expect(recordKey({ code: "Escape" })).toEqual({ cancel: true });
    expect(recordKey({ code: "Escape", ctrlKey: true })).toEqual({ accelerator: "Control+Escape" });
    expect("invalid" in recordKey({ code: "KeyK" })).toBe(true);
    expect("invalid" in recordKey({ code: "KeyK", shiftKey: true })).toBe(true);
  });

  test("keycaps: one per key, in the words on a Windows keyboard", () => {
    expect(keycaps("Control+Alt+Space")).toEqual(["Ctrl", "Alt", "Space"]);
    expect(keycaps("CommandOrControl+Shift+s")).toEqual(["Ctrl", "Shift", "S"]);
    expect(keycaps("Super+Up")).toEqual(["Win", "↑"]);
    expect(keycaps("Control+Plus")).toEqual(["Ctrl", "+"]);
    expect(keycaps("Alt+num4")).toEqual(["Alt", "Num 4"]);
    expect(keycaps("")).toEqual([]);
  });

  test("keycaps on a Mac: ⌘ for Super, and the modifiers by their symbols, never Win", () => {
    expect(keycaps("Super+Shift+Space", true)).toEqual(["⌘", "⇧", "Space"]);
    expect(keycaps("Control+Alt+S", true)).toEqual(["⌃", "⌥", "S"]);
    expect(keycaps("CommandOrControl+Return", true)).toEqual(["⌘", "Return"]);
    expect(recordKey({ code: "KeyK" }, true)).toEqual({ invalid: "Use ⌘, ⌥ or ⌃ with the key" });
  });
});

describe("saving", () => {
  const state = {
    theme: "dark",
    permissionMode: "auto",
    port: 4777,
    shell: { hotkey: "Control+Alt+Space", snipHotkey: "Control+Alt+S", dock: true, startOnLogin: false },
    workspaces: [
      { name: " one ", path: "/a ", permissionMode: "default" },
      { name: "", path: "", fresh: true },
      { name: "two", path: "", fresh: true },
      { name: "three", path: "/c", fresh: true, permissionMode: "" },
      { name: "", path: "/d" },
    ],
  };

  test("a new row is held back until it has a name and a folder; a stored one is always sent", () => {
    expect(state.workspaces.map(isDraft)).toEqual([false, true, true, false, false]);
  });

  test("the body is the whole Settings, trimmed, and maps each sent workspace back to its row", () => {
    const { body, rows } = putBody(state);
    expect(body).toEqual({
      theme: "dark",
      permissionMode: "auto",
      port: 4777,
      shell: state.shell,
      workspaces: [{ name: "one", path: "/a", permissionMode: "default", agent: null }, { name: "three", path: "/c", agent: null }, { name: "", path: "/d", agent: null }],
    });
    expect(rows).toEqual([0, 3, 4]);
  });

  test("a refused row is held back: one never saved is left out, one saved before goes as it was saved", () => {
    const saved = { name: "beta", path: "/b" };
    const workspaces = [
      { name: "alpha", path: "/a" },
      { name: "alpha", path: "/b", refused: "workspace \"alpha\" is listed twice", saved },
      { name: "new", path: "relative", refused: "the path must be absolute" },
      { name: "gamma", path: "/g" },
    ];
    expect(workspaces.map(isHeld)).toEqual([false, true, true, false]);
    const { body, rows } = putBody({ ...state, workspaces });
    expect(body.workspaces.map((w) => w.name)).toEqual(["alpha", "beta", "gamma"]);
    expect(rows).toEqual([0, 1, 3]);
    // A 400 names the sent row; refusedRow gives the page's.
    expect(refusedRow("workspaces.2.path", rows)).toBe(3);
    expect(refusedRow("workspaces[1].name", rows)).toBe(1);
    expect(refusedRow("shell.hotkey", rows)).toBe(-1);
  });

  test("the runner's refusals are said in the page's words", () => {
    expect(refusedSetting("workspaces.0.name", "Too small: expected string to have >=1 characters")).toBe("A workspace needs a name");
    expect(refusedSetting("workspaces.0.path", "Too small: expected string to have >=1 characters")).toBe("A workspace needs a folder");
    expect(refusedSetting("workspaces.1.name", 'workspace "beta" is listed twice')).toBe("Another workspace is already called beta");
    expect(refusedSetting("workspaces.1.path", "the path must be absolute")).toBe("Give the folder’s whole path, from / or ~/");
    expect(refusedSetting("workspaces.1.path", "no folder at /no/such")).toBe("No folder at /no/such");
    expect(refusedSetting("shell.hotkey", "New task already has these keys.")).toBe("New task already has these keys");
    expect(refusedSetting("", undefined)).toBe("This value can’t be saved");
  });

  test("the agent goes at the top when the page has one, and on each workspace: its own, or null to clear it", () => {
    const { body } = putBody({ ...state, agent: "codex", workspaces: [{ name: "a", path: "/a", agent: "claude" }, { name: "b", path: "/b", agent: "codex" }, { name: "c", path: "/c" }] });
    expect(body.agent).toBe("codex");
    expect(body.workspaces.map((w) => w.agent)).toEqual(["claude", "codex", null]);
    // A runner from before agents sent none: none is sent, so it keeps its own.
    expect("agent" in putBody(state).body).toBe(false);
  });

  test("a 400's field is the page's keys, most precise first, in any of the usual spellings", () => {
    expect(fieldKeys("workspaces[1].path", [0, 3])).toEqual(["workspaces.3.path", "workspaces.3", "workspaces"]);
    expect(fieldKeys("workspaces.1.name", [0, 3])).toEqual(["workspaces.3.name", "workspaces.3", "workspaces"]);
    expect(fieldKeys("/shell/hotkey")).toEqual(["shell.hotkey", "shell"]);
    expect(fieldKeys("theme")).toEqual(["theme"]);
    expect(fieldKeys(undefined)).toEqual([]);
  });

  test("move keeps everything and refuses out of range", () => {
    expect(move([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(move([1, 2, 3], 2, 0)).toEqual([3, 1, 2]);
    expect(move([1, 2, 3], 0, 3)).toEqual([1, 2, 3]);
    expect(move([1, 2, 3], -1, 0)).toEqual([1, 2, 3]);
  });
});

describe("the Status section", () => {
  const report = (r: Partial<ShellReport> = {}): PlatformResponse["shell"]["report"] => ({
    os: "macos", startOnLogin: true, hotkeys: { hotkey: true, snipHotkey: true }, dockTransparent: true, screenRecording: "granted", reportedAt: "2026-11-15T00:00:00.000Z", ...r,
  });
  const platform = (layout: PlatformResponse["layout"], shell: PlatformResponse["shell"] = { connected: false, report: null }): PlatformResponse => ({ layout, runner: { running: true, version: "0.1.0" }, shell });
  const byKey = (lines: ReturnType<typeof setupLines>) => Object.fromEntries(lines.map((l) => [l.key, l]));

  test("all well on a Mac: the layout, runner, shell, start at login, shortcuts and Screen Recording, each ok", () => {
    const lines = setupLines(platform("macos", { connected: true, report: report() }), true);
    expect(lines.map((l) => l.key)).toEqual(["layout", "runner", "shell", "startOnLogin", "hotkeys", "screenRecording"]);
    expect(lines.every((l) => l.tone === "ok")).toBe(true);
    expect(lines.some((l) => l.action)).toBe(false);
  });

  test("Screen Recording missing: bad, says what to do, and has the button while the shell runs", () => {
    const line = byKey(setupLines(platform("macos", { connected: true, report: report({ screenRecording: "denied" }) }), true)).screenRecording!;
    expect(line.tone).toBe("bad");
    expect(line.detail).toContain("System Settings");
    expect(line.detail).toContain("Electron");
    expect(line.action).toBe("open_screen_recording");
  });

  test("no shell: it says how to start it, and what it would report is unknown, with no button", () => {
    const lines = byKey(setupLines(platform("macos"), true));
    expect(lines.shell!.tone).toBe("bad");
    expect(lines.shell!.detail).toContain("cleat up");
    expect(lines.startOnLogin!.tone).toBe("unknown");
    expect(lines.screenRecording!.tone).toBe("unknown");
    expect(lines.screenRecording!.action).toBeUndefined();
    expect(lines.hotkeys).toBeUndefined();
  });

  test("windows-wsl and linux have no Screen Recording line; WSL's fixes say In WSL", () => {
    const wsl = byKey(setupLines(platform("windows-wsl"), true));
    expect(wsl.layout!.value).toBe("Windows with WSL");
    expect(wsl.shell!.detail).toContain("In WSL");
    expect(wsl.screenRecording).toBeUndefined();
    const linux = byKey(setupLines(platform("linux", { connected: true, report: report({ os: "linux", screenRecording: undefined }) }), true));
    expect(linux.screenRecording).toBeUndefined();
    expect(linux.shell!.detail).toContain("Linux");
  });

  test("start at login off, or unreadable: says how to turn it on, or how to find out why", () => {
    const off = byKey(setupLines(platform("linux", { connected: true, report: report({ os: "linux", startOnLogin: false }) }), true)).startOnLogin!;
    expect(off.tone).toBe("off");
    expect(off.detail).toContain("cleat shell login on");
    const unread = byKey(setupLines(platform("linux", { connected: true, report: report({ os: "linux", startOnLogin: null }) }), true)).startOnLogin!;
    expect(unread.tone).toBe("bad");
    expect(unread.detail).toContain("cleat shell login status");
  });

  test("a hotkey not registered names it with its keys; an opaque dock gets a line", () => {
    const lines = byKey(setupLines(platform("linux", { connected: true, report: report({ os: "linux", hotkeys: { hotkey: true, snipHotkey: false }, dockTransparent: false }) }), true, { hotkey: "Control+Alt+Space", snipHotkey: "Control+Alt+S" }));
    expect(lines.hotkeys!.tone).toBe("bad");
    expect(lines.hotkeys!.detail).toContain("Snip (Ctrl+Alt+S)");
    expect(lines.hotkeys!.detail).not.toContain("New task");
    expect(lines.dock!.tone).toBe("off");
  });

  test("the runner not reachable, or no platform answer: the runner is bad and the rest unknown", () => {
    for (const lines of [byKey(setupLines(platform("macos", { connected: true, report: report() }), false)), byKey(setupLines(null, false))]) {
      expect(lines.runner!.tone).toBe("bad");
      expect(lines.runner!.detail).toContain("cleat up");
      expect(lines.shell!.tone).toBe("unknown");
    }
  });

  test("a layout the runner can't name says how to fix CLEAT_PLATFORM", () => {
    const line = byKey(setupLines(platform(null), true)).layout!;
    expect(line.tone).toBe("bad");
    expect(line.detail).toContain("CLEAT_PLATFORM");
  });

  test("every line that isn't ok says what to do", () => {
    const cases = [
      setupLines(null, false),
      setupLines(platform("macos"), true),
      setupLines(platform("macos", { connected: true, report: report({ startOnLogin: false, hotkeys: { hotkey: false, snipHotkey: false }, screenRecording: "not-determined" }) }), true),
      setupLines(platform("linux", { connected: true, report: report({ os: "linux", dockTransparent: false, startOnLogin: null }) }), true),
    ];
    for (const line of cases.flat()) {
      expect({ key: line.key, detail: line.detail.length > 10 }).toEqual({ key: line.key, detail: true });
    }
  });

  test("the page has the section's list and its row, and draws it through setupLines", () => {
    expect(html).toContain('id="setup"');
    expect(dock).toContain('id="setup-row"');
    const js = readFileSync(join(WEB, "settings.js"), "utf8");
    expect(js).toContain("/api/platform");
    expect(js).toContain("/api/platform/open-screen-recording");
  });
});

describe("Settings in the island", () => {
  test("has every section the task names, in order: a pill each in the head, Accounts first, one panel each", () => {
    const pills = [...html.matchAll(/data-tab="([a-z]+)"[^>]*>([^<]+)<\/button>/g)].map((m) => [m[1]!, m[2]!]);
    expect(pills.map((p) => p[1])).toEqual(["Accounts", "General", "Agents", "Workspaces", "Keys", "Plugins", "Notch", "About"]);
    expect(pills.map((p) => p[0])).toEqual(SETTINGS_SECTIONS.map((s) => s.key));
    expect(SETTINGS_SECTIONS.map((s) => s.name)).toEqual(pills.map((p) => p[1]!));
    const panels = [...html.matchAll(/class="settings-section" role="tabpanel" data-section="([a-z]+)" aria-labelledby="tab-\1" hidden/g)].map((m) => m[1]);
    expect(panels).toEqual(SETTINGS_SECTIONS.map((s) => s.key));
    // One at a time: every panel starts hidden; settings.js shows the one chosen.
    expect(html.match(/class="settings-section"/g)).toHaveLength(8);
    // A close button in the head; Esc does the same (dock.js).
    expect(html).toContain('id="settings-close"');
  });

  test("opens on the section asked for, else the one shown last, else Accounts; each fits the island", () => {
    expect(settingsSection(null)).toBe("accounts");
    expect(settingsSection("plugins")).toBe("plugins");
    expect(settingsSection(null, "notch")).toBe("notch");
    expect(settingsSection("nope", "notch")).toBe("notch");
    expect(settingsSection("nope", "nope")).toBe("accounts");
    for (const s of SETTINGS_SECTIONS) expect(s.width).toBe(580);
  });

  test("Accounts holds every sign-in (D0082): the agents, Google and its accounts, then the plugins' own", () => {
    const accounts = html.slice(html.indexOf('data-section="accounts"'), html.indexOf('data-section="general"'));
    const order = ['id="agents"', 'id="google-help"', 'id="link-google"', 'id="google-slot"', 'id="google-accounts"', 'id="plugin-accounts"'].map((id) => accounts.indexOf(id));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(dock).toContain('<template id="account-row">');
    // Each account row has a slot under its line for what its sign-in asks.
    const row = dock.slice(dock.indexOf('<template id="account-row">'), dock.indexOf("</template>", dock.indexOf('<template id="account-row">')));
    expect(row).toContain('class="account-slot"');
    // Calm: no glass card, and no dialog over the island: sign-ins are drawn in their rows (D0088).
    expect(html).not.toContain("card glass");
    expect(dock).not.toContain("<dialog");
    const js = readFileSync(join(WEB, "settings.js"), "utf8");
    expect(js).toContain("loginInline(");
    expect(js).not.toMatch(/loginDialog|showModal/);
  });

  test("a sign-in in its row: its status sentence in the row's line, Cancel while it runs, Try again when it failed", () => {
    const base = { line: "Not connected", tone: "off", action: "connect", actionLabel: "Connect" };
    const login = (status: LoginState["status"], more: Partial<LoginState> = {}): LoginState =>
      ({ id: "l1", version: 1, target: { plugin: "x" }, title: "X", status, url: null, open: false, code: false, question: null, lines: [], result: null, ...more }) as LoginState;
    expect(loginRow(null, base)).toEqual(base);
    expect(loginRow(login("cancelled"), base)).toEqual(base);
    expect(loginRow(login("running"), base)).toMatchObject({ line: "Starting…", tone: "muted", action: "cancel", actionLabel: "Cancel" });
    expect(loginRow(login("running", { url: "https://example.com/", open: true }), base).line).toBe("Finish on the page in your browser.");
    expect(loginRow(login("running", { code: true, url: "https://example.com/" }), base).line).toBe("Sign in on the page in your browser, then paste the code it shows.");
    expect(loginRow(login("failed", { result: "denied" }), base)).toMatchObject({ line: "Didn’t connect: denied", tone: "bad", action: "retry", actionLabel: "Try again" });
    expect(loginRow(login("done", { result: "Connected." }), base)).toMatchObject({ line: "Connected.", tone: "ok", action: null });
    expect(pluginAccountLine({ signedIn: true })).toEqual({ line: "Connected", tone: "ok", action: "connect", actionLabel: "Reconnect" });
    expect(pluginAccountLine({ signedIn: false }).actionLabel).toBe("Connect");
  });

  test("plugins that read the linked Google accounts (Calendar, Codes) have no Connect of their own under Accounts (D0081, D0082)", () => {
    const g = ["https://www.googleapis.com/auth/calendar.readonly"];
    const plugins = [
      { id: "calendar", title: "Calendar", enabled: true, error: null, login: true, google: g },
      { id: "codes", title: "Codes", enabled: true, error: null, login: true, google: g },
      { id: "own", title: "Own", enabled: true, error: null, login: true },
      { id: "off", title: "Off", enabled: false, error: null, login: true },
    ];
    expect(ownLogins(plugins).map((p) => p.id)).toEqual(["own"]);
    // Their accounts are chosen in their own row under Plugins, the sign-in drawn there.
    const js = readFileSync(join(WEB, "settings-plugins.js"), "utf8");
    expect(js).toContain("const slot = loginSlot(p.id);");
  });

  test("has a control for every setting of the contract, each named for the 400's field", () => {
    for (const field of ["workspaces", "permissionMode", "theme", "shell.hotkey", "shell.snipHotkey", "shell.dock", "shell.startOnLogin"]) {
      expect({ field, control: html.includes(`data-field="${field}"`) }).toEqual({ field, control: true });
    }
    for (const value of ["system", "light", "dark"]) expect(html).toContain(`name="theme" value="${value}"`);
    for (const value of ["auto", "default"]) expect(html).toContain(`name="permissionMode" value="${value}"`);
  });

  test("never turns the runner's text into markup", () => {
    for (const file of ["settings.js", "settings-accounts.js", "login-dialog.js"]) {
      const js = readFileSync(join(WEB, file), "utf8");
      expect({ file, markup: /innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(js) }).toEqual({ file, markup: false });
    }
  });

  test("Accounts → Google (D0081): each account's scopes in words; Link a Google account starts a google sign-in", () => {
    const g = "https://www.googleapis.com/auth/";
    expect(scopeWords([`${g}calendar.readonly`, `${g}gmail.readonly`, `${g}drive.readonly`])).toBe("Calendar, Gmail, drive.readonly");
    expect(scopeWords([])).toBe("Nothing yet");
    // Out of sight until a plugin that is on uses Google (D0114).
    expect(html).toContain('id="google-row" class="google-row" hidden');
    expect(linkNote([`${g}calendar.readonly`, `${g}gmail.readonly`])).toBe("Asks for Calendar, Gmail in one go.");
    expect(linkNote([])).toBe("");
    expect(html).toContain('id="google-accounts"');
    expect(html).toContain('id="link-google"');
    const js = readFileSync(join(WEB, "settings.js"), "utf8");
    expect(js).toContain('rowLogin("google", $("google-slot"), { google: true }');
  });

  const runner = testRunner();
  afterAll(() => runner.stop());
  test("the runner serves it and its files; /settings is the dock's page, which opens into Settings in a browser", async () => {
    for (const file of ["dock.html", "settings.css", "settings.js", "settings-model.js", "settings-accounts.js", "settings-plugins.js", "theme.js"]) {
      const res = await runner.get(`/assets/${file}`);
      expect({ file, status: res.status }).toEqual({ file, status: 200 });
    }
    const page = await runner.get("/settings");
    expect(await page.text()).toContain("/assets/dock.js");
    expect((await runner.get("/assets/settings.html")).status).toBe(404);
    expect(dock).toContain('<link rel="stylesheet" href="/assets/settings.css">');
  });
});

describe("the Agents section", () => {
  const status = (agent: "claude" | "codex", installed: boolean, loggedIn: boolean, detail = "", fix = ""): AgentStatus => ({ agent, installed, version: installed ? "1.0" : null, loggedIn, login: loggedIn ? "in" : "out", reason: null, detail, fix });
  const answer = (...agents: AgentStatus[]): AgentsResponse => ({ agents, checkedAt: "2026-11-16T00:00:00Z" });

  test("one line per agent, Claude Code first, each saying what it needs and what doctor found", () => {
    const lines = agentLines(answer(status("claude", true, true, "2.1.0 (Claude Code), signed in"), status("codex", true, true, "codex-cli 0.169.0, signed in using ChatGPT")), true);
    expect(lines.map((l) => [l.key, l.name, l.tone, l.value])).toEqual([["claude", "Claude Code", "ok", "Ready"], ["codex", "Codex", "ok", "Ready"]]);
    expect(lines[0]!.detail).toBe("Needs Claude Code installed and signed in. Found 2.1.0 (Claude Code), signed in.");
    expect(lines[1]!.detail).toContain("Needs Codex installed and signed in.");
    expect(lines.map((l) => l.actionLabel)).toEqual(["Sign in again", "Sign in again"]);
    // The row's own line: signed in, and the version doctor found.
    expect(lines.map((l) => l.line)).toEqual(["Signed in · 1.0", "Signed in · 1.0"]);
    expect(agentLines(answer({ ...status("claude", true, true), version: null }), true)[0]!.line).toBe("Signed in");
  });

  test("an agent that can't run says what to do: red when sessions would run on it, amber when nothing uses it", () => {
    const missing = answer(status("claude", true, false, "", "Log in: claude auth login"), status("codex", false, false, "", "bun install in the repo installs it"));
    const [claude, codex] = agentLines(missing, true, ["claude"]);
    expect([claude!.tone, claude!.value, claude!.detail]).toEqual(["bad", "Not signed in", "Needs Claude Code installed and signed in. Log in: claude auth login"]);
    expect(claude!.line).toBe("Not signed in: sessions need it");
    expect([codex!.tone, codex!.value, codex!.line]).toEqual(["off", "Not installed", "Not installed. bun install in the repo installs it"]);
    // Sign in beside one that is installed (D0077); nothing to sign in to beside one that isn't.
    expect([claude!.action, claude!.actionLabel]).toEqual(["login", "Sign in"]);
    expect(codex!.action).toBeUndefined();
    expect(agentLines(missing, true, ["codex"])[1]!.tone).toBe("bad");
    // Installed, not signed in, and nothing uses it: said quietly.
    const quiet = agentLines(answer(status("claude", true, true), status("codex", true, false)), true, ["claude"])[1]!;
    expect([quiet.tone, quiet.line]).toEqual(["off", "Not signed in"]);
  });

  test("a login that couldn't be checked is not \"Not logged in\": amber, with the reason and what to try (D0073)", () => {
    const reason = "claude auth status timed out after 10 s";
    const unknown: AgentStatus = { agent: "claude", installed: true, version: "2.1.0", loggedIn: false, login: "unknown", reason, detail: `2.1.0, couldn't check the sign-in: ${reason}`, fix: "Try: cleat restart" };
    const [claude] = agentLines(answer(unknown, status("codex", true, true)), true, ["claude"]);
    expect([claude!.tone, claude!.value]).toEqual(["off", "Couldn’t check"]);
    expect(claude!.detail).toBe(`Needs Claude Code installed and signed in. Couldn’t check the sign-in: ${reason}. Try: cleat restart`);
    // A definite logout stays red.
    expect(agentLines(answer(status("claude", true, false, "", "Press Sign in (or, in a terminal: cleat login).")), true, ["claude"])[0]!.value).toBe("Not signed in");
  });

  test("unknown before the answer, from a runner without the route, and while the runner is away", () => {
    expect(agentLines(null, true).map((l) => [l.tone, l.value])).toEqual([["unknown", "Unknown"], ["unknown", "Unknown"]]);
    expect(agentLines(answer(status("claude", true, true)), false)[0]!.detail).toContain("Shown once Cleat answers.");
    expect(agentLines(answer(status("claude", true, true)), false)[0]!.line).toBe("Shown once Cleat answers.");
    expect(agentLines(null, true)[0]!.line).toBe("Checking…");
  });

  test("the agents in use: the default and each workspace's own", () => {
    expect(usedAgents(null)).toEqual(["claude"]);
    expect(usedAgents({ agent: "codex", workspaces: [{}, { agent: "claude" }] })).toEqual(["codex", "claude"]);
  });

  test("the page has the default agent's choice and a workspace's own, with Default to clear it", () => {
    expect(html).toContain('data-field="agent"');
    expect(html).toMatch(/<input type="radio" name="agent" value="claude"><span>Claude Code<\/span>/);
    expect(html).toMatch(/<input type="radio" name="agent" value="codex"><span>Codex<\/span>/);
    expect(dock).toMatch(/<select class="select quiet small agent" aria-label="Agent">[\s\S]*<option value="">Agent: default<\/option>[\s\S]*<option value="codex">Codex<\/option>/);
  });
});

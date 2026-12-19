// `cleat setup` and `cleat uninstall`: their flow with the machine's steps faked and the questions
// scripted, against a temp config, data folder and HOME, and the pieces they are built from.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type Actions, type Ask, CANCEL, CANCELLED, commandNote, DEFAULTS, firstRun, MAX_SUGGESTIONS, NO_TERMINAL, nameFor, parseSetupArgs, parseWorkspaceFlag, runnerProblem, setup, type SetupOptions, shellOsOf, shellProgress, suggestWorkspaces, unanswered, workspacesFor } from "../../src/cli/setup";
import { CleatError, decodeReport, failureLines } from "../../src/cli/errors";
import { makeUi } from "../../src/cli/ui";
import { accountsLine, parsePluginsFlag, pluginOffers } from "../../src/cli/setup-plugins";
import { FIRST_RUN_FILE } from "../../src/runner/welcome";
import { parseUninstallArgs, uninstall, type UninstallActions } from "../../src/cli/uninstall";
import { removeShell, startProblem } from "../../src/shell/install";
import { MACHINE, sandboxError } from "../../src/shell/sandbox";
import { platformFor, type Platform } from "../../src/shell/platform";

const REPO = join(import.meta.dir, "..", "..");
const CLI = join(REPO, "src", "cli.ts");

function temp(): string {
  return mkdtempSync(join(tmpdir(), "cleat-setup-"));
}

/** A temp config, data folder and HOME with three project folders: alpha (newest), notes (a CLAUDE.md), projects/gamma (oldest). */
function folders() {
  const dir = temp();
  const env = { CLEAT_CONFIG: join(dir, "config", "config.json"), CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0", CLEAT_FAKE_AGENT: "1" };
  const home = join(dir, "home");
  for (const p of ["alpha/.git", "notes", "projects/gamma/.git"]) mkdirSync(join(home, p), { recursive: true });
  writeFileSync(join(home, "notes", "CLAUDE.md"), "# notes\n");
  const at = (p: string, t: number) => utimesSync(join(home, p), t, t);
  at("projects/gamma/.git", 1_000);
  at("projects/gamma", 1_000);
  at("notes/CLAUDE.md", 2_000);
  at("notes", 2_000);
  at("alpha/.git", 3_000);
  at("alpha", 3_000);
  return { dir, env, home };
}

/** The machine's answers: everything there and logged in, unless a command's answer is given. No Codex. */
function probes(answers: Record<string, string | null> = {}) {
  const base: Record<string, string | null> = {
    "git --version": "git version 2.43.0",
    "claude --version": "2.1.0 (Claude Code)",
    "claude auth status": '{ "loggedIn": true }',
  };
  const all = { ...base, ...answers };
  return { output: (cmd: string[]) => all[cmd.join(" ")] ?? null, codex: () => null as string | null };
}

/** Fake actions that record what was called, in order. */
function actions(overrides: Partial<Actions> = {}) {
  const calls: string[] = [];
  const a: Actions = {
    link: (dir) => (calls.push(`link ${dir ?? "default"}`), 0),
    installShell: async (log) => (calls.push("installShell"), log("installing Electron 39 for linux")),
    startRunner: async (log) => (calls.push("startRunner"), log("cleat runner on http://127.0.0.1:4999 (pid 1, log x)"), 0),
    runnerUrl: async () => "http://127.0.0.1:4999",
    startShell: (prompt) => void calls.push(`startShell ${prompt ? "prompt" : "quiet"}`),
    login: async (on) => (calls.push(`login ${on ? "on" : "off"}`), on),
    ...overrides,
  };
  return { calls, a };
}

type Answer = unknown;

/** Answers given in order, each question's message recorded; `CANCEL` answers as Esc would. Past the last answer, the initial value. */
function scripted(answers: Answer[]): Ask & { asked: string[]; refused: string[] } {
  const asked: string[] = [];
  const refused: string[] = [];
  const next = <T>(message: string, initial: T): T => {
    asked.push(message);
    return (answers.length > 0 ? answers.shift() : initial) as T;
  };
  return {
    asked,
    refused,
    multiselect: async (o) => next(o.message, o.initial),
    select: async (o) => next(o.message, o.initial),
    confirm: async (o) => next(o.message, o.initial),
    text: async (o) => {
      // A text answer goes through validate, as clack does: a refused one is recorded and the next answer is tried.
      for (;;) {
        const v: unknown = next(o.message, o.initial ?? "");
        if (v === CANCEL || typeof v !== "string") return v as typeof CANCEL;
        const why = o.validate?.(v);
        if (!why) return v;
        refused.push(why);
      }
    },
  };
}

const linux: Platform = { ...platformFor("linux"), unavailable: () => null };

/** A plain ui (no terminal, no colour) whose text is kept. */
function plain() {
  let text = "";
  const ui = makeUi({ term: { interactive: false, color: false, unicode: true, columns: 80 }, write: (t) => void (text += t) });
  return { ui, text: () => text };
}

function config(env: { CLEAT_CONFIG: string }) {
  return JSON.parse(readFileSync(env.CLEAT_CONFIG, "utf8"));
}

/** Runs setup with a plain ui; `interactive` says whether a scripted Ask may be asked. */
async function run(options: Partial<SetupOptions>, ask: Ask = DEFAULTS, over: { platform?: Platform; actions?: Actions; probes?: ReturnType<typeof probes> & { claude?: () => string | null }; f?: ReturnType<typeof folders>; interactive?: boolean } = {}) {
  const f = over.f ?? folders();
  const out = plain();
  const fake = actions();
  const code = await setup({ yes: false, ...options }, over.platform ?? linux, over.actions ?? fake.a, ask, { env: f.env, home: f.home, probes: over.probes ?? probes(), ui: out.ui, version: "0.1.0", interactive: over.interactive ?? true });
  return { code, text: out.text(), calls: fake.calls, ...f };
}

describe("setup's flags", () => {
  test("--yes, --workspace name=path or path (repeatable), --link-dir, --no-login, --permission-mode, --hotkey, --snip-hotkey", () => {
    const { home } = folders();
    const parsed = parseSetupArgs(["-y", "--workspace", `web=${join(home, "alpha")}`, `--workspace=${join(home, "notes")}`, "--link-dir", "/bin", "--no-login", "--permission-mode", "ask", "--hotkey", "Control+Shift+K", "--snip-hotkey=Alt+F2"]);
    expect(parsed).toEqual({
      ok: true,
      options: {
        yes: true,
        workspaces: [{ name: "web", path: join(home, "alpha") }, { path: join(home, "notes") }],
        linkDir: "/bin",
        login: false,
        permissionMode: "default",
        hotkey: "Control+Shift+K",
        snipHotkey: "Alt+F2",
      },
    });
    expect(parseSetupArgs([])).toEqual({ ok: true, options: { yes: false } });
    expect(parseSetupArgs(["--permission-mode", "auto"])).toEqual({ ok: true, options: { yes: false, permissionMode: "auto" } });
  });

  test("a wrong word is refused with why: an unknown flag, a missing value, no folder, a bad mode, a hotkey Electron would refuse", () => {
    const { home } = folders();
    expect(parseSetupArgs(["--force"])).toEqual({ ok: false, error: "unknown option: --force" });
    expect(parseSetupArgs(["extra"])).toEqual({ ok: false, error: "unknown option: extra" });
    expect(parseSetupArgs(["--workspace"])).toEqual({ ok: false, error: "--workspace needs a value" });
    expect(parseSetupArgs(["--hotkey", "--yes"])).toEqual({ ok: false, error: "--hotkey needs a value" });
    expect(parseSetupArgs(["--workspace", join(home, "nowhere")])).toMatchObject({ ok: false, error: expect.stringContaining("no folder at") });
    expect(parseSetupArgs(["--permission-mode", "bypassPermissions"])).toMatchObject({ ok: false, error: expect.stringContaining("use auto, or default") });
    expect(parseSetupArgs(["--hotkey", "Space"])).toMatchObject({ ok: false, error: expect.stringContaining("add a modifier") });
    expect(parseSetupArgs(["--snip-hotkey", "Control+Banana"])).toMatchObject({ ok: false, error: expect.stringContaining("Banana is not a key") });
  });

  test("--workspace: a name has no slash; ~ is the home folder; an empty name is refused", () => {
    const { home } = folders();
    expect(parseWorkspaceFlag("alpha", home)).toEqual({ ok: true, entry: { path: join(home, "alpha") } });
    expect(parseWorkspaceFlag("n=notes", home)).toEqual({ ok: true, entry: { name: "n", path: join(home, "notes") } });
    expect(parseWorkspaceFlag("=notes", home)).toMatchObject({ ok: false });
    expect(parseWorkspaceFlag("x=", home)).toMatchObject({ ok: false, error: expect.stringContaining("no folder given") });
  });

  test("the flags that answer every question; without a terminal, setup needs them or --yes", () => {
    expect(unanswered({ yes: false })).toEqual(["--workspace", "--hotkey", "--snip-hotkey", "--permission-mode"]);
    expect(unanswered({ yes: false, workspaces: [], hotkey: "Alt+A", snipHotkey: "Alt+B", permissionMode: "auto" })).toEqual([]);
  });

  test("the command line refuses other words with why, the help and exit code 2", async () => {
    for (const words of [["setup", "--bogus"], ["uninstall", "--nope"], ["doctor", "--yaml"]]) {
      const p = Bun.spawn([process.execPath, CLI, ...words], { cwd: REPO, env: { ...process.env, ...folders().env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      expect(code).toBe(2);
      expect(out).toBe("");
      expect(err).toContain(words[1]!);
      expect(err).toContain("SETUP FLAGS");
    }
  });

  test("plain cleat runs setup only while there is no config", () => {
    const { env } = folders();
    expect(firstRun(env)).toBe(true);
    mkdirSync(join(env.CLEAT_CONFIG, ".."), { recursive: true });
    writeFileSync(env.CLEAT_CONFIG, "{}");
    expect(firstRun(env)).toBe(false);
  });
});

describe("workspaces", () => {
  test("suggested: git repositories and CLAUDE.md folders one or two levels down, newest first; not inside one, hidden or in node_modules", () => {
    const { home } = folders();
    for (const p of ["alpha/inner/.git", ".hidden/x/.git", "node_modules/y/.git", "deep/a/b/.git", "plain"]) mkdirSync(join(home, p), { recursive: true });
    writeFileSync(join(home, "file.txt"), "");
    expect(suggestWorkspaces(home)).toEqual([join(home, "alpha"), join(home, "notes"), join(home, "projects", "gamma")]);
    expect(suggestWorkspaces(join(home, "missing"))).toEqual([]);
  });

  test(`at most ${MAX_SUGGESTIONS}, the newest`, () => {
    const home = join(temp(), "home");
    for (let i = 0; i < 20; i++) {
      mkdirSync(join(home, `p${i}`, ".git"), { recursive: true });
      utimesSync(join(home, `p${i}`, ".git"), 10_000 + i, 10_000 + i);
      utimesSync(join(home, `p${i}`), 10_000 + i, 10_000 + i);
    }
    const got = suggestWorkspaces(home);
    expect(got).toHaveLength(MAX_SUGGESTIONS);
    expect(got[0]).toBe(join(home, "p19"));
    expect(got.at(-1)).toBe(join(home, `p${20 - MAX_SUGGESTIONS}`));
  });

  test("named after their folders, a taken name gets -2; a given name is kept; one in the config keeps its name, mode and agent", () => {
    expect(workspacesFor(["/a/web", "/b/web", "/c/web"])).toEqual([
      { name: "web", path: "/a/web" },
      { name: "web-2", path: "/b/web" },
      { name: "web-3", path: "/c/web" },
    ]);
    expect(workspacesFor([{ path: "/a/web", name: "site" }, "/b/site", "/a/web"])).toEqual([
      { name: "site", path: "/a/web" },
      { name: "site-2", path: "/b/site" },
    ]);
    expect(workspacesFor(["/a/web"], [{ name: "site", path: "/a/web", permissionMode: "default", agent: "codex" }])).toEqual([{ name: "site", path: "/a/web", permissionMode: "default", agent: "codex" }]);
    expect(nameFor("/", [])).toBe("home");
  });

  test("the hotkeys' defaults follow the shell's OS", () => {
    expect(shellOsOf(platformFor("windows-wsl"))).toBe("windows");
    expect(shellOsOf(platformFor("macos"))).toBe("macos");
    expect(shellOsOf(platformFor("linux"))).toBe("linux");
  });
});

describe("setup", () => {
  test("--yes with workspaces: every default, the config written, then link, shell, runner, shell started quietly, login item", async () => {
    const f = folders();
    const { code, text, calls } = await run({ yes: true, workspaces: [{ path: join(f.home, "alpha") }, { path: join(f.home, "notes"), name: "n" }], linkDir: "/some/bin" }, DEFAULTS, { f, interactive: false });
    expect(code).toBe(0);
    expect(calls).toEqual(["link /some/bin", "installShell", "startRunner", "startShell quiet", "login on"]);
    expect(config(f.env)).toMatchObject({
      permissionMode: "auto",
      workspaces: [
        { name: "alpha", path: join(f.home, "alpha") },
        { name: "n", path: join(f.home, "notes") },
      ],
      shell: { hotkey: "Control+Alt+Space", snipHotkey: "Control+Alt+S", dock: true, startOnLogin: true },
    });
    // One line per step, and none of what the steps logged.
    expect(text).toBe("Set up Cleat  0.1.0\n\n✓ Claude Code 2.1.0, signed in\n✓ App installed\n✓ Cleat started · it also starts when you log in\n\nCleat is ready\nIt's open at the top of your screen. The rest is there: pick your folders, and hand it a task.\n");
    expect(text).not.toContain("installing Electron");
    expect(text).not.toContain("pid 1");
  });

  test("--yes on a Mac takes the Command hotkeys, and without workspaces keeps none", async () => {
    const r = await run({ yes: true }, DEFAULTS, { platform: { ...platformFor("macos"), unavailable: () => null }, interactive: false });
    expect(r.code).toBe(0);
    expect(config(r.env)).toMatchObject({ workspaces: [], shell: { hotkey: "Command+Shift+Space", snipHotkey: "Command+Shift+S" } });
  });

  test("--yes on a new config marks the first run, and says the window finishes it; answered on a terminal, the mark goes (D0079)", async () => {
    const f = folders();
    const mark = join(f.env.CLEAT_DATA_DIR, FIRST_RUN_FILE);
    const first = await run({ yes: true }, DEFAULTS, { f, interactive: false });
    expect(first.code).toBe(0);
    expect(existsSync(mark)).toBe(true);
    expect(first.text).toContain("It's open at the top of your screen.");
    // --yes again over that config (the install line run again): the mark is left as it is.
    rmSync(mark);
    const again = await run({ yes: true }, DEFAULTS, { f, interactive: false });
    expect(existsSync(mark)).toBe(false);
    expect(again.text).toContain("Your settings are as they were. Ctrl+Alt+Space starts a task.");
    // Asked on a terminal: the person answered there, so no window is opened for it.
    writeFileSync(mark, "");
    const asked = await run({}, DEFAULTS, { f });
    expect(asked.code).toBe(0);
    expect(existsSync(mark)).toBe(false);
  });

  test("--yes without a shell points to /welcome on the runner instead", async () => {
    const r = await run({ yes: true }, DEFAULTS, { platform: { ...linux, unavailable: () => "no display" }, interactive: false });
    expect(r.text).toContain("Open http://127.0.0.1:4999/welcome in a browser on this machine to finish.");
  });

  test("without a terminal and without --yes it asks nothing: it says to pass --yes or the flags, writes nothing, exit 2", async () => {
    const ask = scripted([]);
    const r = await run({}, ask, { interactive: false });
    expect(r.code).toBe(NO_TERMINAL);
    expect(ask.asked).toEqual([]);
    expect(r.calls).toEqual([]);
    expect(existsSync(r.env.CLEAT_CONFIG)).toBe(false);
    expect(r.text).toContain("Pass --yes to take every default, or answer with --workspace, --hotkey");
  });

  test("without a terminal, the flags for every question are enough", async () => {
    const f = folders();
    const r = await run({ workspaces: [{ path: join(f.home, "notes") }], hotkey: "Alt+Space", snipHotkey: "Alt+S", permissionMode: "default", login: false }, scripted([]), { f, interactive: false });
    expect(r.code).toBe(0);
    expect(config(f.env)).toMatchObject({ permissionMode: "default", workspaces: [{ name: "notes" }], shell: { hotkey: "Alt+Space", snipHotkey: "Alt+S", startOnLogin: false } });
    expect(r.calls).toContain("login off");
  });

  test("asked: picks folders and adds one by path, picks the default, changes a hotkey, ask-for-everything, start at login off; opens the pop-up", async () => {
    const f = folders();
    mkdirSync(join(f.home, "elsewhere", "site"), { recursive: true });
    const ask = scripted([
      [join(f.home, "alpha"), join(f.home, "projects", "gamma"), "\0add"],
      join(f.home, "nowhere"), // refused: no folder
      join(f.home, "alpha"), // refused: already picked
      join(f.home, "elsewhere", "site"),
      "", // refused: a name is needed
      "alpha", // refused: taken
      "my-site",
      false, // no other folder
      "default",
      false, // change the rest
      "gamma", // the default
      "Control+K", // new task
      "Control+K", // refused: the same as new task
      "Alt+Shift+S",
      "Alt+Shift+S", // refused: the same as snip
      "Alt+Shift+J",
      false, // start at login
      ["codes"],
    ]);
    const r = await run({}, ask, { f });
    expect(r.code).toBe(0);
    expect(ask.refused).toEqual([`no folder at ${join(f.home, "nowhere")}`, "that folder is already picked", "a name, as the pop-up shows it", "alpha is taken", "a new task has these keys already", "the snip has these keys already"]);
    expect(config(f.env)).toMatchObject({
      permissionMode: "default",
      workspaces: [
        { name: "gamma", path: join(f.home, "projects", "gamma") },
        { name: "alpha", path: join(f.home, "alpha") },
        { name: "my-site", path: join(f.home, "elsewhere", "site") },
      ],
      shell: { hotkey: "Control+K", snipHotkey: "Alt+Shift+S", chatHotkey: "Alt+Shift+J", startOnLogin: false },
    });
    expect(r.calls).toEqual(["link default", "installShell", "startRunner", "startShell prompt", "login off"]);
    expect(config(f.env).plugins).toEqual({ codes: { enabled: true } });
  });

  test("asked, with the defaults kept: three questions, the rest shown and kept in one, and the pop-up opens", async () => {
    const f = folders();
    const ask = scripted([[join(f.home, "alpha"), join(f.home, "notes")]]);
    const r = await run({}, ask, { f });
    expect(r.code).toBe(0);
    expect(ask.asked).toEqual(["Which folders can sessions run in? Space picks, Enter goes on", "How should sessions ask for permission?", "Keep these?"]);
    expect(r.text).toContain("Ctrl+Alt+Space  a new task, from anywhere\nCtrl+Alt+S      snip part of the screen\nCtrl+Alt+J      the chat in the notch\nCleat starts when you log in\n");
    expect(config(f.env).workspaces.map((w: { name: string }) => w.name)).toEqual(["alpha", "notes"]);
    expect(r.calls).toContain("startShell prompt");
    expect(r.text).toEndWith("Cleat is ready\nThe pop-up is open: type a task and press Enter. Ctrl+Alt+Space opens it again, from anywhere.\n");
  });

  test("the folder list offers the config's workspaces first, ticked, then the suggestions, then Add a folder…", async () => {
    const f = folders();
    mkdirSync(join(f.env.CLEAT_CONFIG, ".."), { recursive: true });
    writeFileSync(f.env.CLEAT_CONFIG, JSON.stringify({ port: 4999, theme: "dark", extra: 1, workspaces: [{ name: "n", path: join(f.home, "notes"), permissionMode: "default" }] }));
    let offered: string[] = [];
    let initial: unknown[] = [];
    const ask = scripted([]);
    const spy: Ask = {
      ...ask,
      multiselect: async (o) => {
        // The folders' list, not the plugins' (asked after Start at login).
        if (o.message.startsWith("Which folders")) {
          offered = o.options.map((x) => x.label);
          initial = o.initial;
        }
        return o.initial;
      },
    };
    const r = await run({}, spy, { f });
    expect(r.code).toBe(0);
    expect(offered).toEqual(["~/notes", "~/alpha", "~/projects/gamma", "Add a folder…"]);
    expect(initial).toEqual([join(f.home, "notes")]);
    // The other keys stay, and the workspace keeps its name and mode.
    expect(config(f.env)).toMatchObject({ port: 4999, theme: "dark", extra: 1, workspaces: [{ name: "n", path: join(f.home, "notes"), permissionMode: "default" }] });
  });

  test("Esc or Ctrl+C at any question cancels: nothing written, nothing done, exit 130", async () => {
    // Each question in turn: the workspaces, permissions, keep these, then Change's: the default, the keys, start at login, plugins.
    for (let at = 0; at <= 8; at++) {
      const f = folders();
      const answers = [[join(f.home, "alpha"), join(f.home, "notes")], "auto", false, "alpha", "Control+K", "Control+L", "Control+M", true].slice(0, at);
      const r = await run({}, scripted([...answers, CANCEL]), { f });
      expect(`${at}: ${r.code}`).toBe(`${at}: ${CANCELLED}`);
      expect(r.calls).toEqual([]);
      expect(existsSync(f.env.CLEAT_CONFIG)).toBe(false);
      expect(r.text).toContain("Stopped. Nothing was written.");
    }
    // In the middle of adding a folder, and in the hotkey's text.
    for (const answers of [["\0add"].map((x) => [x]), [[], "auto", false]] as Answer[][]) {
      const f = folders();
      const r = await run({}, scripted([...answers, CANCEL]), { f });
      expect(r.code).toBe(CANCELLED);
      expect(existsSync(f.env.CLEAT_CONFIG)).toBe(false);
    }
  });

  test("a missing requirement stops it before any question, with its fix; asked, it offers to check again", async () => {
    const f = folders();
    const r = await run({ yes: true }, DEFAULTS, { f, probes: probes({ "claude --version": null }), interactive: false });
    expect(r.code).toBe(1);
    expect(r.calls).toEqual([]);
    expect(existsSync(f.env.CLEAT_CONFIG)).toBe(false);
    expect(r.text).toContain("✗ Claude Code is missing");
    expect(r.text).toContain("Then run cleat update");
    expect(r.text).toContain("https://cleat.kaitila.dev/error/claude-missing#1.");

    // Asked: fixed in another terminal, then Check again goes on.
    let claude: string | null = null;
    const p = { ...probes(), output: (cmd: string[]) => (cmd.join(" ") === "claude --version" ? claude : probes().output(cmd)) };
    const ask = scripted([]);
    const again: Ask = { ...ask, select: async (o) => (o.message === "Once it is fixed" ? ((claude = "2.1.0 (Claude Code)"), true) : o.initial) as never };
    const fixed = await run({}, again, { probes: p });
    expect(fixed.code).toBe(0);
    expect(fixed.text).toContain("✓ Claude Code 2.1.0, signed in\n");

    const quit = await run({}, { ...ask, select: async (o) => (o.message === "Once it is fixed" ? false : o.initial) as never }, { probes: probes({ "claude --version": null }) });
    expect(quit.code).toBe(1);
  });

  test("no git, Node or npm is needed: git missing isn't mentioned (cleat doctor shows it), and Node is not asked about (D0045)", async () => {
    const asked: string[] = [];
    const p = probes({ "git --version": null });
    const r = await run({ yes: true }, DEFAULTS, { probes: { ...p, output: (cmd: string[]) => (asked.push(cmd[0]!), p.output(cmd)) }, interactive: false });
    expect(r.code).toBe(0);
    expect(r.text).not.toContain("git");
    expect(asked).not.toContain("node");
    expect(asked).not.toContain("npm");
  });

  test("Claude Code is the Agent SDK's own when the probe names it: its version and login are asked of that binary", async () => {
    const p = probes({ "/sdk/claude --version": "2.1.322 (Claude Code)", "/sdk/claude auth status": '{ "loggedIn": true }', "claude --version": null });
    const r = await run({ yes: true }, DEFAULTS, { probes: { ...p, claude: () => "/sdk/claude" }, interactive: false });
    expect(r.code).toBe(0);
    expect(r.text).toContain("✓ Claude Code 2.1.322, signed in\n");
  });

  test("not logged in to Claude Code: --yes never logs in for you; it says where you will, and goes on", async () => {
    const r = await run({ yes: true }, DEFAULTS, { probes: probes({ "claude auth status": '{ "loggedIn": false }' }), interactive: false });
    expect(r.code).toBe(0);
    expect(r.text).toContain("✓ Claude Code 2.1.0 · you sign in from the notch\n");
  });

  test("not logged in, on a terminal: it asks, and a yes runs the agent's login, then checks again", async () => {
    let loggedIn = false;
    const p = { ...probes(), output: (cmd: string[]) => (cmd.join(" ") === "claude auth status" ? `{ "loggedIn": ${loggedIn} }` : probes().output(cmd)) };
    const logins: string[] = [];
    const { a } = actions({ agentLogin: async (agent) => (logins.push(agent), (loggedIn = true), 0) });
    const ask = scripted([]);
    const r = await run({}, ask, { probes: p, actions: a });
    expect(ask.asked).toContain("Sign in to Claude Code now? It opens a page in your browser");
    expect(logins).toEqual(["claude"]);
    expect(r.text).toContain("✓ Signed in to Claude Code");

    // A no: nothing is run, and the warning says the command.
    logins.length = 0;
    loggedIn = false;
    const no = await run({}, { ...scripted([]), confirm: async (o) => (o.message.startsWith("Sign in") ? false : o.initial) as never }, { probes: p, actions: a });
    expect(logins).toEqual([]);
    expect(no.text).toContain("▲ Not signed in yet · cleat login does it later");
  });

  test("signed in to Codex alone: a new config takes Codex, and nobody is asked to sign in to Claude Code; a config that is there keeps its agent", async () => {
    const p = { ...probes({ "claude auth status": '{ "loggedIn": false }', "/x/codex --version": "codex-cli 0.169.0", "/x/codex login status": "Logged in using ChatGPT" }), codex: () => "/x/codex" };
    const ask = scripted([]);
    const r = await run({}, ask, { probes: p });
    expect(r.text).toContain("✓ Codex 0.169.0, signed in\n");
    expect(config(r.env).agent).toBe("codex");
    expect(ask.asked.some((q) => q.startsWith("Sign in"))).toBe(false);

    const f = folders();
    mkdirSync(join(f.env.CLEAT_CONFIG, ".."), { recursive: true });
    writeFileSync(f.env.CLEAT_CONFIG, JSON.stringify({ workspaces: [], agent: "claude" }));
    const kept = await run({ yes: true }, DEFAULTS, { f, probes: p, interactive: false });
    expect(config(f.env).agent).toBe("claude");
    expect(kept.text).toContain("✓ Claude Code 2.1.0 · you sign in from the notch\n");

    // Signed in to neither: Claude Code, the default.
    const neither = await run({ yes: true }, DEFAULTS, { probes: { ...probes({ "claude auth status": '{ "loggedIn": false }', "/x/codex --version": "codex-cli 0.169.0" }), codex: () => "/x/codex" }, interactive: false });
    expect(config(neither.env).agent).toBe("claude");
    expect(neither.text).not.toContain("Codex");
  });

  test("the install line again: it changes none of the person's settings, and a first run cut short is still one (D0094)", async () => {
    const f = folders();
    mkdirSync(join(f.env.CLEAT_CONFIG, ".."), { recursive: true });
    const theirs = { workspaces: [{ name: "disk", path: "/away/work" }], permissionMode: "default", theme: "dark", shell: { hotkey: "Alt+F2", snipHotkey: "Alt+F3", chatHotkey: "Alt+F4", dock: false, startOnLogin: false } };
    writeFileSync(f.env.CLEAT_CONFIG, JSON.stringify(theirs));
    const r = await run({ yes: true }, DEFAULTS, { f, interactive: false });
    expect(r.code).toBe(0);
    expect(config(f.env)).toMatchObject(theirs);
    expect(r.calls).toContain("login off");
    expect(r.text).toContain("✓ Cleat started\n");

    // Stopped after the config was written: the mark is there, so the first run still opens.
    writeFileSync(join(f.env.CLEAT_DATA_DIR, FIRST_RUN_FILE), "");
    expect((await run({ yes: true }, DEFAULTS, { f, interactive: false })).text).toContain("It's open at the top of your screen.");
  });

  test("how to get the cleat command: nothing when the terminal has it, a new terminal when a profile names bun's folder, else the line to add", () => {
    const { home } = folders();
    const env = { CLEAT_USER_PATH: "/usr/bin", SHELL: "/bin/zsh" };
    expect(commandNote({}, home, () => null)).toEqual([]);
    expect(commandNote(env, home, () => "/usr/bin/cleat")).toEqual([]);
    expect(commandNote(env, home, () => null)).toEqual(["The app doesn't need it, but to type cleat in a terminal, add this to ~/.zshrc:", '  export PATH="$HOME/.bun/bin:$PATH"']);
    expect(commandNote({ ...env, SHELL: "/usr/bin/fish" }, home, () => null)[1]).toBe('  fish_add_path "$HOME/.bun/bin"');
    writeFileSync(join(home, ".zshrc"), 'export BUN_INSTALL="$HOME/.bun"\n');
    expect(commandNote(env, home, () => null)).toEqual(["In a new terminal, cleat doctor checks everything."]);
  });

  test("on a server, over ssh, the way to finish is a tunnel: there is no browser there", async () => {
    const f = folders();
    Object.assign(f.env, { SSH_CONNECTION: "10.0.0.2 50000 10.0.0.9 22", USER: "ada" });
    const { text } = await run({ yes: true }, DEFAULTS, { f, interactive: false, platform: { ...platformFor("linux"), unavailable: () => "no display" } });
    expect(text).toContain("open http://127.0.0.1:4999/welcome in its browser:\n  ssh -L 4999:127.0.0.1:4999 ada@10.0.0.9\n");
  });

  test("a port that is taken, and how far the app's download is, in plain words", () => {
    expect(runnerProblem(["the runner exited with code 1. The end of /x/runner.log:", "error: Failed to start server. Is port 4777 in use?"], 1, "~/c.json")).toEqual({ message: "another program is using port 4777", hint: 'Quit that program, or set another "port" in ~/c.json.' });
    expect(runnerProblem(["the runner exited with code 1. The end of /x/runner.log:", "boom"], 1, "~/c.json")).toEqual({ message: "the runner exited with code 1" });
    expect(shellProgress("downloading electron-v1-linux-x64.zip: 48 of 110 MB")).toBe("48 of 110 MB");
    expect(shellProgress("bundle: /x/main.cjs")).toBe("");
  });

  test("an app that ends as it starts is a failure, with why and the line that fixes it; start at login that won't take isn't", async () => {
    const said = "FATAL: The SUID sandbox helper binary was found, but is not configured correctly.";
    const paths = { home: "/x", app: "/x/shell", electronExe: "/x/shell/electron" };
    const machine = { ...MACHINE, uid: 501, stat: () => ({ file: true, uid: 501, mode: 0o755, links: 1 }) };
    expect(sandboxError(paths, said, machine).run).toBeUndefined(); // nothing is there to resolve: no command is given
    const { a } = actions({ startShell: async () => Promise.reject(new CleatError("shell-start", "this Linux blocks the sandbox the app keeps its pages in", said, "The command below", 'sudo chown root "/x/chrome-sandbox" && sudo chmod 4755 "/x/chrome-sandbox"')) });
    const r = await run({ yes: true }, DEFAULTS, { actions: a, interactive: false });
    expect(r.code).toBe(1);
    expect(r.text).toContain("✗ Couldn't start the app\n  This Linux blocks the sandbox the app keeps its pages in\n");
    expect(r.text).toContain('\nsudo chown root "/x/chrome-sandbox" && sudo chmod 4755 "/x/chrome-sandbox"\n');
    expect(startProblem("electron: error while loading shared libraries: libnss3.so: cannot open shared object file", 127)[0]).toBe("this machine has no libnss3.so, which the app needs");
    expect(startProblem("", 1)[0]).toBe("it ended at once (1)");
  });

  test("the sandbox is asked about after the app is there and before it starts; where it isn't there, nothing is asked", async () => {
    const { a, calls } = actions({ allowSandbox: async () => void calls.push("allowSandbox") });
    await run({ yes: true }, DEFAULTS, { actions: a, interactive: false });
    expect(calls).toEqual(["link default", "installShell", "allowSandbox", "startRunner", "startShell quiet", "login on"]);
    const none = actions({ installShell: async () => Promise.reject(Object.assign(new Error("EACCES: permission denied"), { code: "EACCES", path: "/x/shell" })), allowSandbox: async () => void none.calls.push("allowSandbox") });
    const r = await run({ yes: true }, DEFAULTS, { actions: none.a, interactive: false });
    expect(none.calls).not.toContain("allowSandbox");
    // A folder that can't be written is not a connection that failed.
    expect(r.text).toContain("✗ Couldn't install the app\n  Permission denied (/x/shell)\n  Change who may write there (ls -ld shows it).\n");
  });

  test("a broken config: its path once, in plain words; from the install line, no command that may not be there", async () => {
    for (const [text, why] of [["{ \"port\": 4777,, }", "it isn't valid JSON, so a comma, quote or bracket is probably missing"], ['{ "port": "x", "workspaces": [] }', 'its "port" isn\'t something Cleat can use'], ['{ "workspaces": [{ "name": "a", "path": "/a" }, { "name": "a", "path": "/b" }] }', 'two of its workspaces are called "a"']] as const) {
      const f = folders();
      mkdirSync(join(f.env.CLEAT_CONFIG, ".."), { recursive: true });
      writeFileSync(f.env.CLEAT_CONFIG, text);
      const r = await run({ yes: true }, DEFAULTS, { f, interactive: false });
      const shown = r.text.slice(0, r.text.indexOf("Why, and"));
      expect(r.code).toBe(1);
      expect(shown).toContain(`✗ Couldn't read your settings\n  ${f.env.CLEAT_CONFIG} can't be used: ${why}\n  Fix the file, or move it away. Then run cleat setup\n`);
      expect(shown.split(f.env.CLEAT_CONFIG).length).toBe(2);
    }
    const failure = { code: "config-read", message: "" } as const;
    expect(failureLines(failure, { again: true, env: { CLEAT_INSTALLER: "1" } }).more).toEqual(["Fix the file, or move it away. Then run the install line again"]);
  });

  test("Codex isn't run or mentioned while Claude Code is signed in (cleat doctor shows it)", async () => {
    const asked: string[] = [];
    const p = { ...probes(), codex: () => "/x/codex" };
    const r = await run({ yes: true }, DEFAULTS, { probes: { ...p, output: (cmd: string[]) => (asked.push(cmd.join(" ")), p.output(cmd)) }, interactive: false });
    expect(r.code).toBe(0);
    expect(r.text).not.toContain("Codex");
    expect(asked.filter((c) => c.startsWith("/x/codex"))).toEqual([]);
  });

  test("without a display the shell steps are skipped and said so; the runner and the link still happen", async () => {
    const r = await run({ yes: true }, DEFAULTS, { platform: { ...platformFor("linux"), unavailable: () => "no display" }, interactive: false });
    expect(r.code).toBe(0);
    expect(r.calls).toEqual(["link default", "startRunner"]);
    expect(r.text).toContain("✓ Cleat started, without its app · there is no display here");
  });

  test("each failing step says what went wrong and the command to retry it; the rest still run, exit 1", async () => {
    const { calls, a } = actions({
      installShell: async () => {
        throw new Error("npm failed");
      },
      startRunner: async (log) => (log("the runner exited with code 1"), 1),
      link: (_d, log) => (log("/bin/cleat is a folder: not replaced"), 1),
    });
    const r = await run({ yes: true }, DEFAULTS, { actions: a, interactive: false });
    expect(r.code).toBe(1);
    // Each step's line, then each failure in words with what to try, one link and the log.
    expect(r.text).toContain("✗ Couldn't link the cleat command\n  /bin/cleat is a folder: not replaced\n");
    expect(r.text).toContain("✗ Couldn't install the app\n  Npm failed\n  Check your connection, and that the disk has room.\n");
    expect(r.text).toContain("✗ Couldn't start Cleat's runner\n  The runner exited with code 1\n");
    // No stack on the screen: it is in the link and the log.
    expect(r.text).not.toContain("    at ");
    const url = /https:\/\/cleat\.kaitila\.dev\/error\/link-failed#(\S+)/.exec(r.text)?.[1];
    expect(decodeReport(url!)).toMatchObject({ code: "link-failed", step: "setup: linking the command" });
    expect(decodeReport(url!)!.details).toContain("npm failed");
    const log = /The details: (\S+)/.exec(r.text)?.[1];
    expect(log).toStartWith(join(r.env.CLEAT_DATA_DIR, "logs"));
    expect(readFileSync(log!, "utf8")).toContain("Error: npm failed\n    at ");
    expect(r.text).toContain("Setup didn't finish. Once that's fixed, run cleat setup again: it goes on from here.");
    expect(calls).not.toContain("startShell quiet");
  });

  test("a runner kept (3) goes on with a warning and exit 3; a login item that fails is said, and Cleat works without it", async () => {
    const kept = actions({ startRunner: async () => 3 });
    const r = await run({ yes: true }, DEFAULTS, { actions: kept.a, interactive: false });
    expect(r.code).toBe(3);
    expect(kept.calls).toContain("startShell quiet");
    expect(r.text).toContain("▲ Cleat runs, on the version from before · a session is busy");

    const broken = actions({
      login: async () => {
        throw new Error("no login items");
      },
    });
    const b = await run({ yes: true, login: false }, DEFAULTS, { actions: broken.a, interactive: false });
    expect(b.code).toBe(0);
    expect(b.text).toContain("▲ Cleat started · it still starts when you log in: Settings changes that\n");
  });

  test("a config it cannot write ends it at once: nothing else is done", async () => {
    const f = folders();
    // A folder where the config's own folder should be.
    writeFileSync(join(f.env.CLEAT_CONFIG, ".."), "");
    const r = await run({ yes: true }, DEFAULTS, { f, interactive: false });
    expect(r.code).toBe(1);
    expect(r.calls).toEqual([]);
    expect(r.text).toContain("✗ Couldn't save your settings\n");
    expect(r.text).toContain("https://cleat.kaitila.dev/error/config-write#1.");
  });

  test("run by the install line (CLEAT_INSTALLER), it leaves the header out: the script's lines and its own are one list", async () => {
    const f = folders();
    const out = plain();
    await setup({ yes: true }, linux, actions().a, DEFAULTS, { env: { ...f.env, CLEAT_INSTALLER: "1" }, home: f.home, probes: probes(), ui: out.ui, version: "0.1.0", interactive: false });
    expect(out.text().split("\n")[0]).toBe("✓ Claude Code 2.1.0, signed in");
  });

  test("the plain text has no colour codes and no cursor movement", async () => {
    const f = folders();
    const r = await run({ yes: true, workspaces: [{ path: join(f.home, "alpha") }] }, DEFAULTS, { f, interactive: false });
    expect(r.text).not.toContain("\x1b");
    expect(r.text).not.toContain("\r");
    expect(r.text.split("\n")[0]).toBe("Set up Cleat  0.1.0");
  });
});

describe("uninstall", () => {
  function fake(installed = true) {
    const calls: string[] = [];
    const a: UninstallActions = {
      shellInstalled: () => installed,
      loginOff: async () => void calls.push("loginOff"),
      stopShell: async () => void calls.push("stopShell"),
      removeShell: () => (calls.push("removeShell"), installed ? ["/shell"] : []),
      stopRunner: async () => (calls.push("stopRunner"), 0),
      unlink: (dir) => (calls.push(`unlink ${dir ?? "default"}`), 0),
    };
    return { calls, a };
  }

  test("start at login off, the shell stopped and removed, the runner stopped, the link removed; config and data kept", async () => {
    const { env } = folders();
    mkdirSync(join(env.CLEAT_CONFIG, ".."), { recursive: true });
    writeFileSync(env.CLEAT_CONFIG, "{}");
    mkdirSync(env.CLEAT_DATA_DIR, { recursive: true });
    const { calls, a } = fake();
    const lines: string[] = [];
    expect(await uninstall({ purge: false }, linux, a, env, (l) => lines.push(l), { kind: "package", name: "cleat" })).toBe(0);
    expect(calls).toEqual(["loginOff", "stopShell", "removeShell", "stopRunner", "unlink default"]);
    expect(existsSync(env.CLEAT_CONFIG)).toBe(true);
    expect(existsSync(env.CLEAT_DATA_DIR)).toBe(true);
    // The command is gone: nothing said after it names it, and a clone only where there is one.
    expect(lines.slice(-4)).toEqual([`kept your settings: ${env.CLEAT_CONFIG}`, `kept your sessions: ${env.CLEAT_DATA_DIR}`, "delete them by hand if you don't want them", "uninstalled. To remove the rest, run: bun remove --global cleat"]);
    await uninstall({ purge: false }, linux, a, env, (l) => lines.push(l), { kind: "git", folder: "/code/cleat" });
    expect(lines.at(-1)).toBe("uninstalled. To remove the rest, delete /code/cleat");
  });

  test("a Mac's three folders are a line each, from ~, so each fits 80 columns", async () => {
    const { env } = folders();
    const support = join(homedir(), "Library", "Application Support");
    const { a } = fake();
    const lines: string[] = [];
    await uninstall({ purge: false }, { ...linux, layout: "macos" }, { ...a, removeShell: () => [join(support, "cleat", "shell"), join(support, "cleat-shell"), join(support, "cleat")] }, env, (l) => lines.push(l));
    expect(lines.filter((l) => l.startsWith("removed "))).toEqual(["cleat/shell", "cleat-shell", "cleat"].map((p) => `removed ~/Library/Application Support/${p}`));
  });

  test("--purge removes the config and the data folder", async () => {
    const { env } = folders();
    mkdirSync(join(env.CLEAT_CONFIG, ".."), { recursive: true });
    writeFileSync(env.CLEAT_CONFIG, '{ "workspaces": [] }');
    mkdirSync(join(env.CLEAT_DATA_DIR, "sessions"), { recursive: true });
    const { a } = fake();
    expect(await uninstall({ purge: true, linkDir: "/b" }, linux, a, env, () => {})).toBe(0);
    expect(existsSync(env.CLEAT_CONFIG)).toBe(false);
    expect(existsSync(join(env.CLEAT_CONFIG, ".."))).toBe(false);
    expect(existsSync(env.CLEAT_DATA_DIR)).toBe(false);
  });

  test("a shell not installed is not stopped; on a Mac its login item is then left; a failing step is said and the rest still run", async () => {
    const { env } = folders();
    const mac = fake(false);
    expect(await uninstall({ purge: false }, { ...platformFor("macos"), unavailable: () => null }, mac.a, env, () => {})).toBe(0);
    expect(mac.calls).toEqual(["removeShell", "stopRunner", "unlink default"]);

    const broken = fake();
    broken.a.stopShell = async () => {
      throw new Error("no answer");
    };
    const lines: string[] = [];
    expect(await uninstall({ purge: false }, linux, broken.a, env, (l) => lines.push(l))).toBe(1);
    expect(lines).toContain("stopping the tray app failed: no answer");
    expect(broken.calls).toContain("unlink default");
  });

  test("windows-wsl without the Windows disk leaves the Windows shell as it is", async () => {
    const { env } = folders();
    const { calls, a } = fake();
    expect(await uninstall({ purge: false }, { ...platformFor("windows-wsl"), unavailable: () => "no /mnt/c" }, a, env, () => {})).toBe(0);
    expect(calls).toEqual(["stopRunner", "unlink default"]);
  });

  test("removeShell: the app folder and the shell's settings folder go, and the home only when nothing else is in it", () => {
    const dir = temp();
    const home = join(dir, "home");
    const paths = { home, app: join(home, "shell"), electronExe: join(home, "shell", "electron") };
    const settings = join(dir, "config", "cleat-shell", "settings.json");
    const platform: Platform = { ...platformFor("linux"), settingsFile: () => settings };
    mkdirSync(join(paths.app, "node_modules"), { recursive: true });
    mkdirSync(join(settings, ".."), { recursive: true });
    writeFileSync(settings, "{}");
    mkdirSync(join(home, "sessions"));
    expect(removeShell(paths, platform)).toEqual([paths.app, join(dir, "config", "cleat-shell")]);
    expect(existsSync(join(home, "sessions"))).toBe(true);
    expect(existsSync(join(dir, "config"))).toBe(true);

    mkdirSync(paths.app);
    const bare = join(dir, "bare");
    expect(removeShell({ home: bare, app: join(bare, "shell"), electronExe: "" }, platform)).toEqual([]);
    mkdirSync(join(bare, "shell"), { recursive: true });
    expect(removeShell({ home: bare, app: join(bare, "shell"), electronExe: "" }, platform)).toEqual([join(bare, "shell"), bare]);
  });
});

describe("setup's Plugins step (D0091)", () => {
  test("--plugins takes a comma list of names, empty for none", () => {
    expect(parseSetupArgs(["--plugins", "calendar,codes"])).toMatchObject({ ok: true, options: { plugins: ["calendar", "codes"] } });
    expect(parseSetupArgs(["--plugins="])).toMatchObject({ ok: true, options: { plugins: [] } });
    expect(parseSetupArgs(["--plugins", "Calendar!"])).toMatchObject({ ok: false });
    expect(parsePluginsFlag(" calendar , calendar ")).toEqual({ ok: true, ids: ["calendar"] });
  });

  test("the built-in plugins are offered with their line, off by default", async () => {
    const offers = await pluginOffers({});
    expect(offers.map((o) => o.id)).toEqual(["calendar", "codes"]);
    expect(offers.every((o) => !o.on && o.google && o.about.length > 0)).toBe(true);
    expect((await pluginOffers({ codes: { enabled: true } })).find((o) => o.id === "codes")?.on).toBe(true);
    expect(await pluginOffers({}, join(tmpdir(), "no-such-plugins-dir"))).toEqual([]);
  });

  test("asked on a terminal: the picked ones are written on, and the outro says where to link their account", async () => {
    const f = folders();
    const ask = scripted([]);
    const spy: Ask = { ...ask, select: async (o) => (o.message === "Keep these?" ? (false as never) : o.initial), multiselect: async (o) => (o.message.startsWith("Which plugins") ? (["calendar"] as never) : o.initial) };
    const r = await run({}, spy, { f });
    expect(r.code).toBe(0);
    const config = JSON.parse(readFileSync(f.env.CLEAT_CONFIG, "utf8"));
    expect(config.plugins).toEqual({ calendar: { enabled: true } });
    expect(r.text).toContain("Calendar needs an account: link it in Settings → Accounts");
  });

  test("--yes changes nothing (the first run in the island offers them); --plugins sets them for a script", async () => {
    const yes = await run({ yes: true }, DEFAULTS);
    expect(JSON.parse(readFileSync(yes.env.CLEAT_CONFIG, "utf8")).plugins).toBeUndefined();
    const flagged = await run({ yes: true, plugins: ["codes", "nope"] }, DEFAULTS);
    expect(JSON.parse(readFileSync(flagged.env.CLEAT_CONFIG, "utf8")).plugins).toEqual({ codes: { enabled: true } });
    expect(flagged.text).toContain("No built-in plugin is called nope");
  });

  test("the accounts line: only for plugins turned on that need one, the app's Settings or the runner's page", () => {
    const offers = [
      { id: "calendar", title: "Calendar", about: "", google: true, login: true, on: false },
      { id: "clock", title: "Clock", about: "", google: false, login: false, on: false },
    ];
    expect(accountsLine(offers, ["clock"], true, null)).toBeNull();
    expect(accountsLine(offers, ["calendar"], false, "http://127.0.0.1:4777")).toContain("http://127.0.0.1:4777/settings");
  });
});

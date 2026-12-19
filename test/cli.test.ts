// How the command line prints (src/cli/ui.ts): when there is a terminal, colour, the marks, spinners,
// hotkeys in words; and that each command, run into a pipe, prints plain lines with no escape codes.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acceleratorError, depthOf, inTones, keyWords, makeUi, marks, paint, stripAnsi, termOf, TONES, type Term, wrap } from "../src/cli/ui";

const REPO = join(import.meta.dir, "..");
const CLI = join(REPO, "src", "cli.ts");
const tty = { isTTY: true, columns: 100 };
const pipe = { isTTY: false };

describe("the terminal", () => {
  test("interactive only with stdin and stdout TTYs, CI not set and TERM not dumb", () => {
    expect(termOf({ TERM: "xterm-256color" }, tty, tty)).toMatchObject({ interactive: true, color: true, columns: 100 });
    expect(termOf({}, pipe, tty).interactive).toBe(false);
    expect(termOf({}, tty, pipe).interactive).toBe(false);
    expect(termOf({ CI: "true" }, tty, tty)).toMatchObject({ interactive: false, color: false });
    expect(termOf({ CI: "0" }, tty, tty).interactive).toBe(true);
    expect(termOf({ TERM: "dumb" }, tty, tty)).toMatchObject({ interactive: false, color: false });
  });

  test("live without stdin: the install line's setup, whose stdin is curl's pipe, has spinners but no prompts (D0094)", () => {
    expect(termOf({ TERM: "xterm" }, pipe, tty)).toMatchObject({ live: true, interactive: false });
    for (const [env, out] of [[{}, pipe], [{ CI: "1" }, tty], [{ TERM: "dumb" }, tty]] as const) expect(termOf(env, pipe, out).live).toBe(false);
  });

  test("the soft colours: 24-bit, 256 or the terminal's 16, each readable on a light and a dark window", () => {
    expect(depthOf({ COLORTERM: "truecolor", TERM: "xterm-256color" })).toBe(16777216);
    expect(depthOf({ TERM: "xterm-256color" })).toBe(256);
    expect(depthOf({ TERM: "xterm" })).toBe(16);
    expect(depthOf({ FORCE_COLOR: "1", COLORTERM: "truecolor" })).toBe(16);
    expect(paint(true, 16777216).green("ok")).toBe("\x1b[38;2;100;129;122mok\x1b[39m");
    expect(paint(true, 256).red("no")).toBe("\x1b[38;5;131mno\x1b[39m");
    // clack's own colours become ours; with 16 they stay.
    expect(inTones("\x1b[36m?\x1b[39m", 256)).toBe("\x1b[38;5;66m?\x1b[39m");
    expect(inTones("\x1b[36m?\x1b[39m", 16)).toBe("\x1b[36m?\x1b[39m");
    const lum = (rgb: readonly number[]) => rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
    for (const [name, { rgb }] of Object.entries(TONES)) {
      const white = 1.05 / (lum(rgb) + 0.05);
      const dark = (lum(rgb) + 0.05) / (lum([21, 24, 26]) + 0.05);
      expect(`${name}: ${Math.min(white, dark) >= 4}`).toBe(`${name}: true`);
    }
    // The install script's own copies are the same.
    const script = readFileSync(join(REPO, "site", "install.sh"), "utf8");
    for (const name of ["sea", "rose", "fog"] as const) {
      expect(script).toContain(`${name.toUpperCase()}='\\033[38;2;${TONES[name].rgb.join(";")}m'`);
      expect(script).toContain(`${name.toUpperCase()}='\\033[38;5;${TONES[name].ansi256}m'`);
    }
  });

  test("colour: FORCE_COLOR wins, else NO_COLOR turns it off, else only to a TTY", () => {
    expect(termOf({ NO_COLOR: "1" }, tty, tty).color).toBe(false);
    expect(termOf({ NO_COLOR: "" }, tty, tty).color).toBe(true);
    expect(termOf({}, tty, pipe).color).toBe(false);
    expect(termOf({ FORCE_COLOR: "1" }, pipe, pipe).color).toBe(true);
    expect(termOf({ FORCE_COLOR: "0" }, tty, tty).color).toBe(false);
    expect(termOf({ FORCE_COLOR: "1", NO_COLOR: "1" }, tty, tty).color).toBe(true);
  });

  test("paint without colour is the text itself; with it, SGR codes that strip back to the text", () => {
    expect(paint(false).green("ok")).toBe("ok");
    expect(paint(true).green("ok")).toBe("\x1b[32mok\x1b[39m");
    expect(stripAnsi(paint(true).bold(paint(true).red("x")))).toBe("x");
    expect(marks(false)).toMatchObject({ ok: "+", fail: "x", skip: "-" });
    expect(marks(true)).toMatchObject({ ok: "✓", fail: "✗", skip: "–" });
  });
});

describe("the ui", () => {
  const plain: Term = { interactive: false, color: false, unicode: true, columns: 80 };
  const live: Term = { interactive: true, color: true, unicode: true, columns: 60 };

  test("without a terminal a spinner prints nothing until it ends, then one line; progress lines are left out", async () => {
    let out = "";
    const ui = makeUi({ term: plain, write: (t) => void (out += t), guide: true });
    const s = ui.spin("Installing");
    expect(out).toBe("");
    s.update("downloading Electron");
    s.end("ok", "installed", ["more"]);
    expect(out).toBe("✓ installed\n  more\n");
    out = "";
    await ui.task("Step", async () => {
      throw new Error("broke");
    }, () => ({ state: "ok" }));
    expect(out).toBe("✗ Step: broke\n");
    out = "";
    ui.intro("cleat setup");
    ui.step(1, "Requirements");
    ui.outro("done");
    expect(out).toBe("cleat setup\n\n\n1. Requirements\n\ndone\n");
  });

  test("on a terminal a spinner redraws one line, hides the cursor and shows it again, and fits the width", async () => {
    let out = "";
    const ui = makeUi({ term: live, write: (t) => void (out += t), guide: true });
    const s = ui.spin("Installing");
    s.update("x".repeat(200));
    await Bun.sleep(100);
    s.end("ok", "installed");
    expect(out).toContain("\x1b[?25l");
    expect(out.endsWith(`\x1b[?25h${paint(true).gray("│")}  ${paint(true).green("✓")} installed\n`)).toBe(true);
    for (const frame of out.split("\r").slice(1, -1)) expect(Bun.stringWidth(stripAnsi(frame).replace("\x1b[2K", ""))).toBeLessThanOrEqual(60);
  });
});

describe("the living mark", () => {
  test("takes one column of the margin, so the words stand where the step's end puts them; then nothing moves", async () => {
    let out = "";
    const ui = makeUi({ term: { interactive: false, live: true, color: false, unicode: true, columns: 40 }, write: (t) => void (out += t), margin: true });
    const s = ui.spin("Casting off…");
    s.end("ok", "Cleat started");
    expect(out).toBe("\x1b[?25l\r\x1b[2K ⣀⣁ Casting off…\r\x1b[2K\x1b[?25h  ✓ Cleat started\n");
    const length = out.length;
    await Bun.sleep(250);
    expect(out.length).toBe(length);
  });
});

describe("wrapping on a terminal", () => {
  test("at spaces, the continuation under the text after the mark; a word too long is cut; colour is not counted", () => {
    expect(wrap("✓ short", 40)).toEqual(["✓ short"]);
    expect(wrap("✓ command linked: the folder is not on the PATH, add it", 24)).toEqual(["✓ command linked: the", "  folder is not on the", "  PATH, add it"]);
    expect(wrap("x".repeat(50), 20)).toEqual(["x".repeat(20), "x".repeat(20), "x".repeat(10)]);
    const green = paint(true).green("✓");
    expect(wrap(`${green} ${"word ".repeat(6).trim()}`, 22).map(stripAnsi)).toEqual(["✓ word word word word", "  word word"]);
  });
});

describe("hotkeys", () => {
  test("an Electron accelerator: modifiers then one key, at least one modifier", () => {
    for (const ok of ["Control+Alt+Space", "Command+Shift+S", "CommandOrControl+K", "Alt+F12", "Super+Plus", "Ctrl+Shift+Up"]) expect(`${ok}: ${acceleratorError(ok)}`).toBe(`${ok}: null`);
    expect(acceleratorError("")).toContain("type a hotkey");
    expect(acceleratorError("Space")).toContain("add a modifier");
    expect(acceleratorError("Control+")).toContain("joined by +");
    expect(acceleratorError("Hyper+K")).toContain("Hyper is not a modifier");
    expect(acceleratorError("Control+Alt")).toContain("end with a key");
    expect(acceleratorError("Control+F25")).toContain("not a key");
    expect(acceleratorError("Control+Ctrl+K")).toBe("each modifier once");
  });

  test("in words, as the keys are named", () => {
    expect(keyWords("Control+Alt+Space")).toBe("Ctrl+Alt+Space");
    expect(keyWords("Command+Shift+S")).toBe("Cmd+Shift+S");
  });
});

describe("every command into a pipe", () => {
  function env() {
    const dir = mkdtempSync(join(tmpdir(), "cleat-cli-"));
    return { ...process.env, CLEAT_CONFIG: join(dir, "config.json"), CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0", CLEAT_PLATFORM: "linux", XDG_DATA_HOME: join(dir, "share"), XDG_CONFIG_HOME: join(dir, "xdg"), HOME: join(dir, "home"), DISPLAY: "", WAYLAND_DISPLAY: "" };
  }
  const run = (words: string[], extra: Record<string, string | undefined> = {}) => {
    const p = Bun.spawnSync([process.execPath, CLI, ...words], { cwd: REPO, env: { ...env(), ...extra }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    return { out: p.stdout.toString(), err: p.stderr.toString(), code: p.exitCode };
  };

  test("help, status, stop and doctor print plain lines: no colour, no cursor movement, no spinner frames", () => {
    for (const [words, extra] of [[["help"], {}], [["status"], {}], [["stop"], { NO_COLOR: "1" }], [["doctor"], { TERM: "dumb" }], [["help"], { CI: "1" }]] as [string[], Record<string, string>][]) {
      const r = run(words, extra);
      expect(`${words.join(" ")}: ${JSON.stringify(r.out + r.err).match(/\\u001b|\\r/)}`).toBe(`${words.join(" ")}: null`);
    }
    const status = run(["status"]);
    expect(status).toMatchObject({ code: 1, out: "– not running\n" });
    expect(run(["stop"]).out).toBe("✓ not running\n");
  });

  test("help is grouped, gh-style, and fits 80 columns", () => {
    const { out, code } = run(["help"]);
    expect(code).toBe(0);
    for (const heading of ["USAGE", "GET STARTED", "RUNNER", "SHELL", "PLUGINS", "MORE", "SETUP FLAGS", "EXAMPLES"]) expect(out).toContain(`\n${heading}`);
    for (const line of out.split("\n")) expect(line.length).toBeLessThanOrEqual(80);
  });

  test("plugin new writes the plugin beside the config in plain lines; a bad or taken name exits 1; no name is a usage error", () => {
    const e = env();
    const go = (words: string[]) => {
      const p = Bun.spawnSync([process.execPath, CLI, ...words], { cwd: REPO, env: e, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 20_000 });
      return { out: p.stdout.toString() + p.stderr.toString(), code: p.exitCode };
    };
    const made = go(["plugin", "new", "hacker-news"]);
    expect(made.code).toBe(0);
    const file = join(e.CLEAT_CONFIG, "..", "plugins", "hacker-news", "plugin.ts");
    expect(existsSync(file)).toBe(true);
    expect(made.out).toContain(`wrote ${file}`);
    expect(made.out).toContain("the runner is not running");
    expect(made.out).not.toContain("\x1b");
    expect(go(["plugin", "new", "hacker-news"])).toMatchObject({ code: 1, out: expect.stringContaining("is there already") });
    expect(go(["plugin", "new", "Bad_Name"]).code).toBe(1);
    expect(go(["plugin", "new"]).code).not.toBe(0);
  });

  test("FORCE_COLOR colours even a pipe", () => {
    expect(run(["help"], { FORCE_COLOR: "1" }).out).toContain("\x1b[1mUSAGE\x1b[22m");
  });

  test("what the config warns about is said once, as a line of the list, after the step", () => {
    const dir = mkdtempSync(join(tmpdir(), "cleat-cli-warn-"));
    const file = join(dir, "config.json");
    writeFileSync(file, '{ "workspaces": [], "plugins": [] }');
    for (const words of [["status"], ["doctor"], ["stop"]]) {
      const { out, err } = run(words, { CLEAT_CONFIG: file });
      expect(err).toBe("");
      expect(out.split("\n").filter((l) => l.includes("plugin ids"))).toEqual([`▲ ${file}: plugins: must be an object of plugin ids; left out`]);
    }
  });

  test("doctor --json is one JSON document: the layout, ok, and every check", () => {
    const { out } = run(["doctor", "--json"]);
    const report = JSON.parse(out);
    expect(report.layout).toBe("linux");
    expect(typeof report.ok).toBe("boolean");
    expect(report.checks.map((c: { name: string }) => c.name)).not.toContain("node and npm");
    for (const c of report.checks) expect(Object.keys(c).filter((k) => k !== "later").sort()).toEqual(["detail", "fix", "name", "needed", "ok"]);
  });

  test("setup without a terminal and without --yes asks nothing: it says to pass --yes or the flags and exits 2, with no config written", () => {
    const e = env();
    const p = Bun.spawnSync([process.execPath, CLI, "setup"], { cwd: REPO, env: { ...e, NO_COLOR: "1" }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 20_000 });
    expect(p.exitCode).toBe(2);
    expect(p.stdout.toString()).toContain("Pass --yes to take every default");
    expect(p.stdout.toString()).not.toContain("\x1b");
    expect(existsSync(e.CLEAT_CONFIG)).toBe(false);
  });
});

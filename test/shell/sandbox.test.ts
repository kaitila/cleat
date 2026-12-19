// The app's sandbox on Linux (D0094): seen blocked before the app starts, one file asked about once, sudo on nothing
// else. The kernel, the file's owner, sudo and the person's answer are faked; nothing here runs as root.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withRunnerUrl } from "../../shell/src/settings";
import { makeUi } from "../../src/cli/ui";
import { followRunner, startAndWait } from "../../src/shell/install";
import { type Platform, platformFor } from "../../src/shell/platform";
import { allowSandbox, MACHINE, sandboxBlocked, sandboxError, sandboxFile, type SandboxMachine, sandboxPath } from "../../src/shell/sandbox";

const APPARMOR = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";

/** An installed app in a temp folder, its Electron a script that notes what it is run with. */
function app(os: "linux" | "macos" = "linux") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cleat-sandbox-")));
  const home = join(dir, "cleat");
  const dist = join(home, "shell", "node_modules", "electron", "dist");
  mkdirSync(dist, { recursive: true });
  const paths = { home, app: join(home, "shell"), electronExe: join(dist, "electron") };
  writeFileSync(paths.electronExe, `#!/bin/sh\necho "$@" >>"${dir}/ran"\n`);
  chmodSync(paths.electronExe, 0o755);
  writeFileSync(sandboxFile(paths), "helper");
  chmodSync(sandboxFile(paths), 0o755);
  for (const f of ["main.cjs", "dock-preload.cjs", "snip-preload.cjs", "popup-preload.cjs"]) writeFileSync(join(paths.app, f), "");
  const settings = join(dir, "settings", "settings.json");
  mkdirSync(join(dir, "settings"));
  const platform: Platform = { ...platformFor(os), unavailable: () => null, shellPaths: () => paths, settingsFile: () => settings, electronFlags: () => [], pidAlive: () => false };
  return { dir, paths, platform, settings, ran: () => (existsSync(join(dir, "ran")) ? readFileSync(join(dir, "ran"), "utf8") : "") };
}

/** A kernel that blocks it, and a sudo that does as it is told, but only to `stat`'s answers. */
function machine(over: Partial<SandboxMachine> = {}, kernel: Record<string, string> = { [APPARMOR]: "1\n" }) {
  const ran: string[][] = [];
  const now: { uid?: number; mode?: number } = {};
  const m: SandboxMachine = {
    ...MACHINE,
    off: false,
    sudo: "/usr/bin/sudo",
    read: (p) => kernel[p] ?? null,
    list: () => [],
    stat: (p) => {
      const s = MACHINE.stat(p);
      return s && { ...s, ...now };
    },
    run: async (cmd) => {
      ran.push(cmd);
      if (cmd[1] === "chown") now.uid = 0;
      if (cmd[1] === "chmod") now.mode = 0o4755;
      return 0;
    },
    ...over,
  };
  return { m, ran };
}

function screen(answer: string | null) {
  let text = "";
  let asked = 0;
  const ui = makeUi({ term: { interactive: false, live: true, color: false, unicode: true, columns: 80 }, margin: true, write: (t) => void (text += t), answer: async () => (asked++, answer) });
  return { ui, text: () => text, asked: () => asked };
}

describe("the app's sandbox on Linux", () => {
  test("blocked by the kernel's setting with a file that isn't root's; else not", () => {
    const { paths, platform } = app();
    expect(sandboxBlocked(paths, platform, machine().m)).toBe(APPARMOR);
    expect(sandboxBlocked(paths, platform, machine({}, { [APPARMOR]: "0\n" }).m)).toBeNull();
    expect(sandboxBlocked(paths, platform, machine({}, {}).m)).toBeNull();
    expect(sandboxBlocked(paths, platform, machine({}, { "/proc/sys/kernel/unprivileged_userns_clone": "0" }).m)).not.toBeNull();
    expect(sandboxBlocked(paths, platform, machine({ stat: () => ({ file: true, uid: 0, mode: 0o4755, links: 1 }) }).m)).toBeNull();
    // Root's alone, or setuid alone, is not enough.
    expect(sandboxBlocked(paths, platform, machine({ stat: () => ({ file: true, uid: 0, mode: 0o755, links: 1 }) }).m)).toBe(APPARMOR);
    expect(sandboxBlocked(paths, platform, machine({ stat: () => ({ file: true, uid: 501, mode: 0o4755, links: 1 }) }).m)).toBe(APPARMOR);
    // Somebody's own AppArmor profile for this Electron; root, which runs without a sandbox; another OS.
    expect(sandboxBlocked(paths, platform, machine({ list: () => ["cleat"], read: (p) => (p === APPARMOR ? "1" : `profile cleat ${paths.electronExe} flags=(unconfined) { userns, }`) }).m)).toBeNull();
    expect(sandboxBlocked(paths, { ...platform, electronFlags: () => ["--no-sandbox"] }, machine().m)).toBeNull();
    expect(sandboxBlocked(paths, platform, machine({ off: true }).m)).toBeNull();
    expect(sandboxBlocked(paths, { ...platform, layout: "macos" }, machine().m)).toBeNull();
  });

  test("Enter is yes: one sentence, one question, the two commands on that one file, and on it goes", async () => {
    const { paths, platform } = app();
    for (const answer of ["\n", "y\n", "Yes\n"]) {
      const { m, ran } = machine();
      const s = screen(answer);
      expect(await allowSandbox(s.ui, paths, platform, m)).toBe(true);
      const file = sandboxFile(paths);
      expect(ran).toEqual([["/usr/bin/sudo", "chown", "root", file], ["/usr/bin/sudo", "chmod", "4755", file]]);
      expect(s.asked()).toBe(1);
      expect(s.text()).toBe("\n  The app keeps its pages in a sandbox, which this Linux allows only if one\n  file, chrome-sandbox, may run as root.\n  Allow that one file? It takes your password [Y/n] \n  ✓ Sandbox allowed · chrome-sandbox, and nothing else\n");
      // Allowed: not asked again.
      expect(await allowSandbox(s.ui, paths, platform, m)).toBe(true);
      expect(s.asked()).toBe(1);
    }
  });

  test("no, no terminal, no sudo, or a password that isn't taken: nothing more is run, and the app isn't started", async () => {
    const { paths, platform } = app();
    for (const [answer, over, runs] of [["n\n", {}, 0], ["nope\n", {}, 0], [null, {}, 0], ["\n", { sudo: null }, 0], ["\n", { run: async () => 1 }, 0]] as const) {
      const { m, ran } = machine(over);
      expect(await allowSandbox(screen(answer).ui, paths, platform, m)).toBe(false);
      expect(ran.length).toBe(runs);
    }
    const piped = makeUi({ term: { interactive: false, color: false, unicode: true, columns: 80 }, write: () => {}, answer: async () => "\n" });
    const { m, ran } = machine();
    expect(await allowSandbox(piped, paths, platform, m)).toBe(false);
    expect(ran).toEqual([]);
  });

  test("a link, a second name, or a folder that leads elsewhere is refused, and no command is offered for it", async () => {
    const elsewhere = join(mkdtempSync(join(tmpdir(), "cleat-else-")), "bash");
    writeFileSync(elsewhere, "#!/bin/sh\n");
    const link = app();
    renameSync(sandboxFile(link.paths), `${sandboxFile(link.paths)}.old`);
    symlinkSync(elsewhere, sandboxFile(link.paths));
    const hard = app();
    linkSync(sandboxFile(hard.paths), join(hard.dir, "again"));
    const folder = app();
    const dist = join(folder.paths.app, "node_modules");
    renameSync(dist, join(folder.dir, "moved"));
    symlinkSync(join(folder.dir, "moved"), dist);
    for (const { paths, platform } of [link, hard, folder]) {
      const { m, ran } = machine();
      const s = screen("\n");
      expect(sandboxBlocked(paths, platform, m)).toBe(APPARMOR);
      expect(sandboxPath(paths, m)).toBeNull();
      expect(await allowSandbox(s.ui, paths, platform, m)).toBe(false);
      expect({ ran, asked: s.asked() }).toEqual({ ran: [], asked: 0 });
      expect(sandboxError(paths, "", m).run).toBeUndefined();
    }
    // Changed between the two commands: the second isn't run.
    const { paths, platform } = app();
    const { m, ran } = machine();
    const run = m.run;
    m.run = async (cmd) => {
      const code = await run(cmd);
      renameSync(sandboxFile(paths), `${sandboxFile(paths)}.old`);
      symlinkSync(elsewhere, sandboxFile(paths));
      return code;
    };
    expect(await allowSandbox(screen("\n").ui, paths, platform, m)).toBe(false);
    expect(ran.map((r) => r[1])).toEqual(["chown"]);
    // A link above our folder (a home that is one) is the person's own: the path given to sudo is the real one.
    const moved = app();
    symlinkSync(moved.paths.home, join(moved.dir, "link"));
    const via = { home: join(moved.dir, "link"), app: join(moved.dir, "link", "shell"), electronExe: join(moved.dir, "link", "shell", "node_modules", "electron", "dist", "electron") };
    expect(sandboxPath(via, machine().m)).toBe(sandboxFile(moved.paths));
  });

  test("refused, the failure has today's words and the commands; allowed already, it doesn't say them again", () => {
    const { paths } = app();
    const e = sandboxError(paths, "x", machine().m);
    expect(e.message).toBe("this Linux blocks the sandbox the app keeps its pages in");
    expect(e.run).toBe(`sudo chown root "${sandboxFile(paths)}" && sudo chmod 4755 "${sandboxFile(paths)}"`);
    expect(sandboxError(paths, "x", machine({ stat: () => ({ file: true, uid: 0, mode: 0o4755, links: 1 }) }).m).run).toBeUndefined();
  });
});

describe("the app follows the runner's address", () => {
  const at = (file: string) => JSON.parse(readFileSync(file, "utf8")).runnerUrl as string;

  test("the settings' runnerUrl becomes the runner's, the rest kept; one on another machine is left", async () => {
    const { platform, settings, ran } = app("macos");
    expect(await followRunner("http://127.0.0.1:4888", platform)).toBe(false);
    expect(existsSync(settings)).toBe(false);
    writeFileSync(settings, JSON.stringify({ runnerUrl: "http://127.0.0.1:4777", runner: { kind: "local", repo: "/r", bun: "/b" } }));
    expect(await followRunner("http://127.0.0.1:4888", platform)).toBe(false);
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ runnerUrl: "http://127.0.0.1:4888", runner: { kind: "local", repo: "/r", bun: "/b" } });
    writeFileSync(settings, JSON.stringify({ runnerUrl: "http://10.0.0.9:4777" }));
    expect(await followRunner("http://127.0.0.1:4888", platform)).toBe(false);
    expect(at(settings)).toBe("http://10.0.0.9:4777");
    expect(ran()).toBe("");
    expect(withRunnerUrl("broken", "http://127.0.0.1:1/x")).toBe('{\n  "runnerUrl": "http://127.0.0.1:1"\n}\n');
  });

  test("an app that runs is stopped, to be started on the new address; one already there, or with no display to come back on, isn't", async () => {
    const { platform, settings, ran, dir } = app("macos");
    writeFileSync(settings, JSON.stringify({ runnerUrl: "http://127.0.0.1:4777" }));
    writeFileSync(join(dir, "settings", "shell.pid"), "4242");
    const running: Platform = { ...platform, pidAlive: () => !ran().includes("--quit") };
    expect(await followRunner("http://127.0.0.1:4888", { ...running, unavailable: () => "no display" })).toBe(false);
    expect(at(settings)).toBe("http://127.0.0.1:4777");
    expect(await followRunner("http://127.0.0.1:4777", running)).toBe(false);
    expect(ran()).toBe("");
    expect(await followRunner("http://127.0.0.1:4888", running)).toBe(true);
    expect(at(settings)).toBe("http://127.0.0.1:4888");
    expect(ran()).toContain("--quit");
    // And it starts again: the fake Electron ends well, as one that handed over does.
    await startAndWait(false, { ...platform, pidAlive: () => false }, 3000);
    expect(ran().trim().split("\n").length).toBe(2);
  });
});

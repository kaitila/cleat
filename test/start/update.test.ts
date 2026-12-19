// `cleat update` and `cleat login` (D0045): the steps they run, with the running faked.
import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { currentCommit, installKind, loginCommand, PACKAGE, packageName, parseLoginAgent, parseUpdateArgs, pinned, type Step, type UpdateDeps, update, updateSteps } from "../../src/cli/update";

const OLD = "4981510" + "a".repeat(33);
const NEW = "8b5b377cb839f1d6b0f984cb4171be10efc3696f";

/** update's world, stubbed: nothing reaches GitHub, bun or a runner. */
function world(over: Partial<UpdateDeps> = {}): { deps: Partial<UpdateDeps>; ran: string[][] } {
  const ran: string[][] = [];
  return {
    ran,
    deps: {
      run: async (s) => (ran.push(s.cmd), 0),
      kind: "package",
      app: "/app",
      bun: "/bun",
      latest: async () => NEW,
      current: () => OLD,
      runningBuild: async () => null,
      build: () => "b-new",
      ...over,
    },
  };
}

describe("update", () => {
  test("a folder with .git is a checkout; one in bun's global node_modules is the package; anything else is neither", () => {
    const dir = mkdtempSync(join(tmpdir(), "cleat-update-"));
    expect(installKind(dir)).toBe("other");
    const pkg = join(dir, "bun", "install", "global", "node_modules", "cleat");
    mkdirSync(pkg, { recursive: true });
    expect(installKind(pkg)).toBe("package");
    mkdirSync(join(dir, ".git"));
    expect(installKind(dir)).toBe("git");
  });

  test("a copy that is neither is not touched: it says what to do, exit 1", async () => {
    const ran: string[][] = [];
    const lines: string[] = [];
    expect(await update((l) => lines.push(l), { run: async (s) => (ran.push(s.cmd), 0), kind: "other", app: "/x", bun: "/bun" })).toBe(1);
    expect(ran).toEqual([]);
    expect(lines[0]).toContain("bun install -g github:kaitila/");
  });

  test("the package's name for bun remove is package.json's", () => {
    expect(packageName()).toBe(JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "package.json"), "utf8")).name);
  });

  test("a checkout pulls (fast-forward only) and runs bun install; a package is installed again from GitHub by main's commit; both then run up from the new code", () => {
    expect(updateSteps("git", "/app", "/bun").map((s) => s.cmd)).toEqual([
      ["git", "-C", "/app", "pull", "--ff-only"],
      ["/bun", "install"],
      ["/bun", "/app/src/cli.ts", "up"],
    ]);
    expect(updateSteps("package", "/app", "/bun", NEW).map((s) => s.cmd)).toEqual([
      ["/bun", "add", "--global", `${PACKAGE}#${NEW}`],
      ["/bun", "/app/src/cli.ts", "up"],
    ]);
    expect(PACKAGE).toMatch(/^github:kaitila\//);
  });

  test("a failing step stops it, with its exit code", async () => {
    const ran: string[][] = [];
    const run = async (s: Step) => (ran.push(s.cmd), s.cmd.includes("pull") ? 1 : 0);
    const lines: string[] = [];
    expect(await update((l) => lines.push(l), { run, kind: "git", app: "/app", bun: "/bun", current: () => null, runningBuild: async () => null })).toBe(1);
    expect(ran).toEqual([["git", "-C", "/app", "pull", "--ff-only"]]);
    expect(lines.at(-1)).toContain("failed (exit 1)");
    ran.length = 0;
    const w = world();
    expect(await update(() => {}, w.deps)).toBe(0);
    expect(w.ran).toHaveLength(2);
  });

  test("a package is installed by main's newest commit, not by the bare spec bun may answer from its cache (D0083)", async () => {
    // bun's cache holds the older commit: given `github:kaitila/cleat` alone it installed that one again.
    const w = world();
    const lines: string[] = [];
    expect(await update((l) => lines.push(l), w.deps)).toBe(0);
    expect(w.ran[0]).toEqual(["/bun", "add", "--global", pinned(NEW)]);
    expect(w.ran[0]).not.toContain(PACKAGE);
    expect(lines[0]).toBe(`main is at 8b5b377, this copy at 4981510: installing ${PACKAGE}#${NEW} with bun`);
  });

  test("when main's commit can't be learned, nothing is installed: exit 1, and it says how to install by hand", async () => {
    const w = world({ latest: async () => null });
    const lines: string[] = [];
    expect(await update((l) => lines.push(l), w.deps)).toBe(1);
    expect(w.ran).toEqual([]);
    expect(lines.at(-1)).toContain(`bun add --global ${PACKAGE}#<commit>`);
  });

  test("a runner on an older build: it names both commits and builds, then runs up, which restarts it", async () => {
    let installed = OLD;
    const w = world({
      runningBuild: async () => "b-old",
      current: () => installed,
      run: async (s) => {
        w.ran.push(s.cmd);
        if (s.cmd.includes("add")) installed = NEW;
        return 0;
      },
    });
    const lines: string[] = [];
    expect(await update((l) => lines.push(l), w.deps)).toBe(0);
    expect(lines.slice(1)).toEqual(["installed 8b5b377 (build b-new)", "the runner runs build b-old, from 4981510: up restarts it on 8b5b377"]);
    // up runs from the new code, after the install: start there sees the build differ and restarts the runner.
    expect(w.ran.at(-1)).toEqual(["/bun", "/app/src/cli.ts", "up"]);
  });

  test("--to <version> installs that release's commit (the app's Update button, D0098); other words are refused", async () => {
    expect(parseUpdateArgs([])).toEqual({});
    expect(parseUpdateArgs(["--to", "0.3.0"])).toEqual({ to: "0.3.0" });
    for (const bad of [["--to"], ["--to", "main"], ["--to", "0.3.0;ls"], ["0.3.0"], ["--to", "0.3.0", "x"]]) expect(parseUpdateArgs(bad)).toBeNull();
    const asked: (string | undefined)[] = [];
    const w = world({ to: "0.3.0", latest: async (to) => (asked.push(to), NEW) });
    const lines: string[] = [];
    expect(await update((l) => lines.push(l), w.deps)).toBe(0);
    expect(asked).toEqual(["0.3.0"]);
    expect(w.ran[0]).toEqual(["/bun", "add", "--global", pinned(NEW)]);
    expect(lines[0]).toContain("version 0.3.0 is at 8b5b377");
  });

  test("a runner already on the new build is said to be so; with none running, up starts one", async () => {
    const lines: string[] = [];
    await update((l) => lines.push(l), world({ runningBuild: async () => "b-new", current: () => NEW }).deps);
    expect(lines.at(-1)).toBe("the runner already runs this build (b-new)");
    lines.length = 0;
    await update((l) => lines.push(l), world().deps);
    expect(lines.at(-1)).toBe("no runner answers: up starts one");
  });

  test("the commit of a global package is read from bun's global lockfile, else from its pinned spec", () => {
    const global = mkdtempSync(join(tmpdir(), "cleat-update-global-"));
    const app = join(global, "node_modules", "cleat");
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, "package.json"), JSON.stringify({ name: "cleat" }));
    expect(currentCommit("package", app)).toBeNull();
    writeFileSync(join(global, "package.json"), JSON.stringify({ dependencies: { cleat: `github:kaitila/cleat#${NEW}` } }));
    expect(currentCommit("package", app)).toBe(NEW);
    writeFileSync(join(global, "bun.lock"), `{\n  "packages": {\n    "cleat": ["cleat@github:kaitila/cleat#4981510", {}, "kaitila-cleat-4981510"],\n  }\n}\n`);
    expect(currentCommit("package", app)).toBe("4981510");
  });
});

describe("login", () => {
  test("claude by default, or codex; anything else is refused", () => {
    expect(parseLoginAgent([])).toBe("claude");
    expect(parseLoginAgent(["claude"])).toBe("claude");
    expect(parseLoginAgent(["codex"])).toBe("codex");
    expect(parseLoginAgent(["gpt"])).toBeNull();
    expect(parseLoginAgent(["claude", "codex"])).toBeNull();
  });

  test("runs the binaries the runner runs, else the ones on the PATH", () => {
    expect(loginCommand("claude", "/sdk/claude", null)).toEqual(["/sdk/claude", "auth", "login"]);
    expect(loginCommand("claude", null, null)).toEqual(["claude", "auth", "login"]);
    expect(loginCommand("codex", null, "/sdk/codex")).toEqual(["/sdk/codex", "login"]);
    expect(loginCommand("codex", null, null)).toEqual(["codex", "login"]);
  });
});

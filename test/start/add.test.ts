// `cleat add [[name=]<folder>]`: one more workspace, through a running runner's PUT /api/settings or the
// config file, against a temp config and temp folders (D0136).
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addWorkspace, withWorkspace } from "../../src/cli/add";
import type { Settings } from "../../src/shared/protocol";

function temp() {
  const dir = mkdtempSync(join(tmpdir(), "cleat-add-"));
  const env = { CLEAT_CONFIG: join(dir, "config", "config.json"), CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0" };
  for (const p of ["code/web", "other/web", "notes"]) mkdirSync(join(dir, p), { recursive: true });
  return { dir, env };
}

function config(env: { CLEAT_CONFIG: string }, workspaces: { name: string; path: string }[], extra: Record<string, unknown> = {}) {
  mkdirSync(join(env.CLEAT_CONFIG, ".."), { recursive: true });
  writeFileSync(env.CLEAT_CONFIG, JSON.stringify({ workspaces, ...extra }));
}

const noRunner = { runnerUrl: async () => null };

describe("withWorkspace", () => {
  test("names the folder after itself, with -2 when that is taken", () => {
    const one = withWorkspace([], { path: "/a/web" });
    expect("added" in one && one.added).toEqual({ name: "web", path: "/a/web" });
    const two = withWorkspace([{ name: "web", path: "/a/web" }], { path: "/b/web" });
    expect("added" in two && two.added.name).toBe("web-2");
  });

  test("a given name is kept, or numbered when taken", () => {
    const given = withWorkspace([], { path: "/a/web", name: "site" });
    expect("added" in given && given.added.name).toBe("site");
    const taken = withWorkspace([{ name: "site", path: "/x" }], { path: "/a/web", name: "site" });
    expect("added" in taken && taken.added.name).toBe("site-2");
  });

  test("a folder that is a workspace already is left as it is", () => {
    expect(withWorkspace([{ name: "w", path: "/a/web/" }], { path: "/a/web" })).toEqual({ already: { name: "w", path: "/a/web/" } });
  });
});

describe("addWorkspace into the config file", () => {
  test("the working folder by default, kept after the others, unknown keys kept", async () => {
    const { dir, env } = temp();
    config(env, [{ name: "notes", path: join(dir, "notes") }], { mine: 1 });
    const got = await addWorkspace(undefined, noRunner, env, join(dir, "code/web"));
    expect(got).toEqual({ added: { name: "web", path: join(dir, "code/web") }, via: "config" });
    const file = JSON.parse(readFileSync(env.CLEAT_CONFIG, "utf8"));
    expect(file.workspaces.map((w: { name: string }) => w.name)).toEqual(["notes", "web"]);
    expect(file.mine).toBe(1);
  });

  test("name=folder, relative to the working folder", async () => {
    const { dir, env } = temp();
    config(env, []);
    const got = await addWorkspace("site=code/web", noRunner, env, dir);
    expect(got).toEqual({ added: { name: "site", path: join(dir, "code/web") }, via: "config" });
  });

  test("the same folder twice is said, not added", async () => {
    const { dir, env } = temp();
    config(env, [{ name: "web", path: join(dir, "code/web") }]);
    expect(await addWorkspace(join(dir, "code/web"), noRunner, env)).toEqual({ already: { name: "web", path: join(dir, "code/web") } });
  });

  test("no folder there, or no config yet, is an error and writes nothing", async () => {
    const { dir, env } = temp();
    const none = await addWorkspace(join(dir, "nope"), noRunner, env);
    expect("error" in none && none.error).toContain("no folder at");
    const fresh = await addWorkspace(join(dir, "notes"), noRunner, env);
    expect("error" in fresh && fresh.error).toContain("cleat setup");
  });
});

describe("addWorkspace through a running runner", () => {
  test("PUTs the settings it GETs, with the folder at the end", async () => {
    const { dir, env } = temp();
    const now = { theme: "system", permissionMode: "auto", agent: "claude", workspaces: [{ name: "notes", path: join(dir, "notes") }], shell: null, notchSides: { left: "sessions", right: "sessions", below: "sessions" }, port: 4777 } as unknown as Settings;
    const calls: { method: string; body?: unknown }[] = [];
    const fake = (async (_url: URL, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return Response.json(now);
    }) as unknown as typeof fetch;
    const got = await addWorkspace(join(dir, "code/web"), { runnerUrl: async () => "http://127.0.0.1:4777", fetch: fake }, env);
    expect(got).toEqual({ added: { name: "web", path: join(dir, "code/web") }, via: "runner" });
    expect(calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
    expect((calls[1]!.body as Settings).workspaces.map((w) => w.name)).toEqual(["notes", "web"]);
  });

  test("the runner's refusal is said", async () => {
    const { dir, env } = temp();
    const fake = (async (_url: URL, init?: RequestInit) =>
      init?.method === "PUT" ? Response.json({ field: "workspaces.0.path", error: "no folder at /x" }, { status: 400 }) : Response.json({ workspaces: [] })) as unknown as typeof fetch;
    const got = await addWorkspace(join(dir, "notes"), { runnerUrl: async () => "http://127.0.0.1:4777", fetch: fake }, env);
    expect(got).toEqual({ error: "no folder at /x" });
  });
});

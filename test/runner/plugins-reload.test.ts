// Reload plugins (T-0036): what a reload imports afresh is plugin.ts and the files it imports.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginInfo } from "../../src/shared/protocol";
import { fakePluginAgent } from "../../src/runner/plugin-agent";
import { Plugins } from "../../src/runner/plugins";
import { testRunner } from "./helpers";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

let dir = "";
let plugins: Plugins;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cleat-reload-"));
  dirs.push(dir);
  plugins = new Plugins({ builtInDir: join(dir, "none"), userDir: join(dir, "plugins"), settings: () => ({}), dataDir: join(dir, "data"), agent: fakePluginAgent(), send: () => {} });
});

function write(path: string, source: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), source);
}

async function reload(id = "mine"): Promise<PluginInfo> {
  await plugins.load();
  return plugins.list().find((p) => p.id === id)!;
}

const titled = (title: string) => `export default { title: ${JSON.stringify(title)}, async view() { return { sections: [] }; } };`;
const USES_TITLE = `import { title } from "./title"; export default { title, async view() { return { sections: [] }; } };`;

test("POST /api/plugins/reload runs the new code of a file plugin.ts re-exports", async () => {
  const r = testRunner();
  try {
    await r.pluginsLoaded;
    const real = join(dir, "elsewhere", "plugin.ts");
    const view = (title: string) => `export default { title: "Real", async view() { return { sections: [{ rows: [{ title: "${title}" }] }] }; } };`;
    const shown = async () => {
      expect((await r.post("/api/plugins/reload", {})).status).toBe(200);
      r.plugins.view("mine", true);
      await r.plugins.settled("mine");
      return r.plugins.view("mine")?.view?.sections[0]?.rows[0]?.title;
    };
    write("elsewhere/plugin.ts", view("old"));
    mkdirSync(join(r.dir, "plugins", "mine"), { recursive: true });
    writeFileSync(join(r.dir, "plugins", "mine", "plugin.ts"), `export { default } from ${JSON.stringify(real)};`);
    expect(await shown()).toBe("old");
    write("elsewhere/plugin.ts", view("new"));
    expect(await shown()).toBe("new");
    write("elsewhere/plugin.ts", view("old"));
    expect(await shown()).toBe("old");
  } finally {
    await r.stop();
    rmSync(r.dir, { recursive: true, force: true });
  }
});

test("a reload works out a view shown before again and sends it, so an open tab shows the new code at once", async () => {
  const sent: { type: string; plugin?: string; view?: { view: { sections: { rows: { title: string }[] }[] } | null } }[] = [];
  plugins = new Plugins({ builtInDir: join(dir, "none"), userDir: join(dir, "plugins"), settings: () => ({}), dataDir: join(dir, "data"), agent: fakePluginAgent(), send: (m) => sent.push(m as (typeof sent)[number]) });
  const rows = (title: string) => `export default { title: "Mine", async view() { return { sections: [{ rows: [{ title: "${title}" }] }] }; } };`;
  write("plugins/mine/plugin.ts", rows("version one"));
  await reload();
  plugins.view("mine");
  await plugins.settled("mine");
  write("plugins/mine/plugin.ts", rows("version two"));
  sent.length = 0;
  await reload();
  await plugins.settled("mine");
  // Asked without `fresh`, as the tab asks when it opens again.
  expect(plugins.view("mine")?.view?.sections[0]?.rows[0]?.title).toBe("version two");
  const pushed = sent.filter((m) => m.type === "plugin_view" && m.plugin === "mine").at(-1);
  expect(pushed?.view?.view?.sections[0]?.rows[0]?.title).toBe("version two");
});

test("a file imported through others, in a circle, through a symlink, as JSON or with require", async () => {
  write("plugins/mine/plugin.ts", `import { a } from "./a"; export default { title: a(), async view() { return { sections: [] }; } };`);
  write("plugins/mine/a.ts", `import { b } from "./linked"; export const sep = "-"; export const a = () => b();`);
  write("real/b.ts", `import { sep } from "../plugins/mine/a"; import j from "./j.json"; const c = require("./c.cjs"); export const b = () => ["b1", j.j, c].join(sep);`);
  write("real/j.json", `{ "j": "j1" }`);
  write("real/c.cjs", `module.exports = "c1";`);
  symlinkSync(join(dir, "real", "b.ts"), join(dir, "plugins", "mine", "linked.ts"));
  expect(await reload()).toMatchObject({ title: "b1-j1-c1", error: null });
  write("real/j.json", `{ "j": "j2" }`);
  expect((await reload()).title).toBe("b1-j2-c1");
  write("real/c.cjs", `module.exports = "c2";`);
  expect((await reload()).title).toBe("b1-j2-c2");
  write("plugins/mine/a.ts", `import { b } from "./linked"; export const sep = "+"; export const a = () => b();`);
  expect((await reload()).title).toBe("b1+j2+c2");
  // Nothing is left beside the plugin's files.
  expect(readdirSync(join(dir, "plugins", "mine")).sort()).toEqual(["a.ts", "linked.ts", "plugin.ts"]);
});

test("a file imported only when the view runs", async () => {
  write("plugins/mine/plugin.ts", `export default { title: "Lazy", async view() { return { sections: [], note: (await import("./note")).note }; } };`);
  const note = async () => {
    await reload();
    plugins.view("mine", true);
    await plugins.settled("mine");
    return plugins.view("mine")?.view?.note;
  };
  write("plugins/mine/note.ts", `export const note = "one";`);
  expect(await note()).toBe("one");
  write("plugins/mine/note.ts", `export const note = "two";`);
  expect(await note()).toBe("two");
});

test("an unchanged file is not run again, and two plugins share one copy of a changed one", async () => {
  const runs = ((globalThis as { reloadRuns?: string[] }).reloadRuns = []) as string[];
  write("shared.ts", `globalThis.reloadRuns.push("shared"); export const title = "Shared";`);
  write("plugins/one/plugin.ts", `import { title } from "../../shared"; globalThis.reloadRuns.push("one"); ${titled("One")} export { title };`);
  write("plugins/two/plugin.ts", `import { title } from "../../shared"; globalThis.reloadRuns.push("two"); ${titled("Two")} export { title };`);
  await reload();
  await reload();
  expect(runs.splice(0)).toEqual(["shared", "one", "two"]);
  write("plugins/two/plugin.ts", `import { title } from "../../shared"; globalThis.reloadRuns.push("two again"); ${titled("Two")} export { title };`);
  await reload();
  expect(runs.splice(0)).toEqual(["two again"]);
  write("shared.ts", `globalThis.reloadRuns.push("shared again"); export const title = "Shared";`);
  await reload();
  expect(runs.splice(0)).toEqual(["shared again", "one", "two again"]);
});

test.each([
  ["is missing", null],
  ["has a syntax error", "export const title = ;"],
  ["lacks the export", `export const other = "x";`],
  ["throws", `throw new Error("boom"); export const title = "x";`],
])("an imported file that %s is an error until it is fixed", async (_, source) => {
  write("plugins/mine/plugin.ts", USES_TITLE);
  if (source !== null) write("plugins/mine/title.ts", source);
  expect((await reload()).error).toContain("plugin.ts could not be loaded");
  expect((await reload()).error).toContain("plugin.ts could not be loaded");
  write("plugins/mine/title.ts", `export const title = "Fixed";`);
  expect(await reload()).toMatchObject({ title: "Fixed", error: null });
  write("plugins/mine/title.ts", `export const title = "Changed";`);
  expect(await reload()).toMatchObject({ title: "Changed", error: null });
});

test("a plugin that worked, broke and was fixed, with a file after the one that threw", async () => {
  write("plugins/mine/plugin.ts", `import { title } from "./title"; import { end } from "./end"; export default { title: title + end, async view() { return { sections: [] }; } };`);
  write("plugins/mine/title.ts", `export const title = "A";`);
  write("plugins/mine/end.ts", `export const end = "1";`);
  expect((await reload()).title).toBe("A1");
  write("plugins/mine/title.ts", `throw new Error("boom"); export const title = "B";`);
  write("plugins/mine/end.ts", `export const end = "2";`);
  expect((await reload()).error).toContain("boom");
  write("plugins/mine/title.ts", `export const title = "C";`);
  write("plugins/mine/end.ts", `export const end = "3";`);
  expect(await reload()).toMatchObject({ title: "C3", error: null });
});

// Not on macOS CI: there Bun sometimes runs a file that was loaded but never ran (b.ts, which imports the
// broken one) with its old source after it is edited, and whether it does turns on things as unrelated as a
// comment in src/plugin.ts (PR #121 changed only that, and this failed there while main passed). It runs
// on Linux CI and on a Mac outside CI.
test.skipIf(process.platform === "darwin" && Boolean(process.env.CI)).each([
  ["a missing file", `import "./gone"; export const c = "c";`],
  ["a syntax error", "export const c = ;"],
  ["a missing export", `export const other = "x";`],
  ["a throw", `throw new Error("boom"); export const c = "c";`],
])("%s deep among files that import each other, until it is fixed", async (_, source) => {
  write("plugins/mine/plugin.ts", `import { a } from "./a"; import { b } from "./b"; import { d } from "./d"; export default { title: a + b + d, async view() { return { sections: [] }; } };`);
  write("plugins/mine/a.ts", `import { b } from "./b"; import { c } from "./c"; export const a = "a" + b + c;`);
  write("plugins/mine/b.ts", `import { c } from "./c"; import { d } from "./d"; export const b = "b" + c + d;`);
  write("plugins/mine/c.ts", source);
  write("plugins/mine/d.ts", `export const d = "d1";`);
  expect((await reload()).error).toContain("plugin.ts could not be loaded");
  expect((await reload()).error).toContain("plugin.ts could not be loaded");
  write("plugins/mine/c.ts", `export const c = "c";`);
  write("plugins/mine/d.ts", `export const d = "d2";`);
  expect(await reload()).toMatchObject({ title: "abcd2cbcd2d2", error: null });
  // Broken again, then every file edited, the ones that import the broken one too.
  write("plugins/mine/c.ts", source);
  write("plugins/mine/d.ts", `export const d = "d3";`);
  expect((await reload()).error).toContain("plugin.ts could not be loaded");
  write("plugins/mine/plugin.ts", `import { a } from "./a"; import { b } from "./b"; import { d } from "./d"; export default { title: ["new", a, b, d].join(" "), async view() { return { sections: [] }; } };`);
  write("plugins/mine/a.ts", `import { b } from "./b"; import { c } from "./c"; export const a = "A" + b + c;`);
  write("plugins/mine/b.ts", `import { c } from "./c"; import { d } from "./d"; export const b = "B" + c + d;`);
  write("plugins/mine/c.ts", `export const c = "C";`);
  write("plugins/mine/d.ts", `export const d = "D";`);
  expect(await reload()).toMatchObject({ title: "new ABCDC BCD D", error: null });
});

test("an import that never settles: the load ends with an error that says to restart, at once the next time", async () => {
  plugins = new Plugins({ builtInDir: join(dir, "none"), userDir: join(dir, "plugins"), settings: () => ({}), dataDir: join(dir, "data"), agent: fakePluginAgent(), send: () => {}, importTimeoutMs: 300 });
  write("plugins/mine/plugin.ts", `import { title } from "./title"; export default { title, async view() { return { sections: [] }; } };`);
  write("plugins/mine/title.ts", `await new Promise(() => {}); export const title = "never";`);
  const started = Date.now();
  expect((await reload()).error).toContain("in a terminal: cleat restart");
  expect(Date.now() - started).toBeLessThan(3000);
  // Bun can't drop a module still loading: another load doesn't wait on it again.
  write("plugins/mine/title.ts", `export const title = "Fixed";`);
  const again = Date.now();
  expect((await reload()).error).toContain("in a terminal: cleat restart");
  expect(Date.now() - again).toBeLessThan(250);
});

test("a JSON file that is cut short, until it is whole", async () => {
  write("plugins/mine/plugin.ts", `import { title } from "./title"; export default { title, async view() { return { sections: [] }; } };`);
  write("plugins/mine/title.ts", `import j from "./title.json"; export const title = j.title;`);
  write("plugins/mine/title.json", `{ "title": `);
  expect((await reload()).error).toContain("plugin.ts could not be loaded");
  expect((await reload()).error).toContain("plugin.ts could not be loaded");
  write("plugins/mine/title.json", `{ "title": "Whole" }`);
  expect(await reload()).toMatchObject({ title: "Whole", error: null });
});

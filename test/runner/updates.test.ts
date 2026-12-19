// New versions (D0098): what is newer, the checks, and an update's start and its failures. Nothing reaches GitHub or bun.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/runner/config";
import { startServer } from "../../src/runner/server";
import { isNewer, Updates, type UpdatesOptions, VERSION } from "../../src/runner/updates";
import type { HealthResponse, UpdateInfo } from "../../src/shared/protocol";
import { connect, testRunner } from "./helpers";
import { cutOffByRestart } from "../../src/shared/at-work";

const make = (over: Partial<UpdatesOptions> = {}) => {
  const said: UpdateInfo[] = [];
  return { said, u: new Updates({ current: "0.2.0", dataDir: "/data", busy: () => false, changed: (i) => said.push(i), latest: async () => "0.3.0", install: () => new Promise(() => {}), ...over }) };
};

test("newer goes by the three numbers; anything else is never newer", () => {
  expect(isNewer("0.10.0", "0.9.9")).toBe(true);
  expect(isNewer("v1.0.0", "0.9.9")).toBe(true);
  for (const [a, b] of [["0.2.0", "0.2.0"], ["0.1.9", "0.2.0"], ["next", "0.2.0"], ["0.3.0-beta", "0.2.0"]]) expect(isNewer(a!, b!)).toBe(false);
});

describe("a check", () => {
  test("finds a newer release, with its page", async () => {
    const { u, said } = make();
    expect(await u.check()).toMatchObject({ current: "0.2.0", latest: "0.3.0", available: true, notesUrl: "https://github.com/kaitila/cleat/releases/tag/v0.3.0", status: "idle", error: null });
    expect(said.map((i) => i.status)).toEqual(["checking", "idle"]);
  });

  test("an older or no release offers nothing: a copy ahead of it is not taken back", async () => {
    for (const latest of ["0.1.0", "0.2.0", null]) expect(await make({ latest: async () => latest }).u.check()).toMatchObject({ available: false, notesUrl: null, error: null });
  });

  test("that fails says so only when the person asked, and keeps what was known", async () => {
    let down = false;
    const { u } = make({ latest: async () => { if (down) throw new Error("offline"); return "0.3.0"; } });
    await u.check();
    down = true;
    expect(await u.check(true)).toMatchObject({ available: true, error: null });
    expect((await u.check()).error).toContain("Couldn’t reach GitHub");
  });
});

describe("an update", () => {
  test("starts once for the newest release; not with none, nor while a task runs", async () => {
    const ran: string[][] = [];
    let busy = true;
    const { u } = make({ busy: () => busy, install: (...a) => (ran.push(a), new Promise(() => {})) });
    expect(u.install()).toEqual({ error: "Cleat is up to date." });
    await u.check();
    expect(u.install()).toEqual({ error: "A task is running. Update when it’s done." });
    busy = false;
    expect(u.install()).toMatchObject({ status: "installing" });
    expect(u.install()).toMatchObject({ status: "installing" });
    expect(ran).toEqual([["0.3.0", join("/data", "update.log")]]);
  });

  test("that ends with this runner still here says why, and can be tried again", async () => {
    for (const [code, words] of [[1, "didn’t finish"], [3, "Press Update again"]] as const) {
      const { u } = make({ install: async () => code });
      await u.check();
      u.install();
      await Bun.sleep(1);
      expect(u.info()).toMatchObject({ status: "idle", available: true, error: expect.stringContaining(words) });
    }
  });
});

describe("the routes", () => {
  const t = testRunner();
  const dir = mkdtempSync(join(tmpdir(), "cleat-updates-"));
  const r = startServer(loadConfig({ CLEAT_CONFIG: join(dir, "c.json"), CLEAT_DATA_DIR: join(dir, "data"), CLEAT_PORT: "0", CLEAT_FAKE_AGENT: "1" }), undefined, undefined, {}, undefined, undefined, {}, {}, dir, {}, { current: "0.2.0", latest: async () => "0.3.0", install: () => new Promise(() => {}) });
  afterAll(async () => void (await Promise.all([t.stop(), r.stop()])));
  const post = (path: string) => fetch(r.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });

  test("the version is package.json's", async () => {
    const version = (JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "package.json"), "utf8")) as { version: string }).version;
    expect(VERSION).toBe(version);
    expect(((await (await t.get("/health")).json()) as HealthResponse).version).toBe(version);
    expect(await (await t.get("/api/update")).json()).toMatchObject({ current: version, latest: null, available: false, status: "idle" });
  });

  test("check, then install, each told on the socket", async () => {
    const ws = await connect(r);
    expect((await post("/api/update/install")).status).toBe(409);
    expect(await (await post("/api/update/check")).json()).toMatchObject({ available: true, latest: "0.3.0" });
    const res = await post("/api/update/install");
    expect(res.status).toBe(202);
    await ws.waitFor((m) => m.type === "update" && m.update.status === "installing");
    ws.close();
  });
});

test("a restart cuts off the runner's own turns and open approvals, not a turn in a terminal (D0103)", () => {
  expect(cutOffByRestart({ status: "running" })).toBe(true);
  expect(cutOffByRestart({ status: "waiting_approval" })).toBe(true);
  expect(cutOffByRestart({ status: "running", terminalTurn: true })).toBe(false);
  expect(cutOffByRestart({ status: "idle" })).toBe(false);
});

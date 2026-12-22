// What a picture in a task shows (src/runner/pictures.ts, D0131), with a model that is a function here,
// and POST /api/images/read.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ABOUT_MAX, aboutFrom, Pictures, READ_MAX_BYTES, READING_MODEL } from "../../src/runner/pictures";
import type { AskCall } from "../../src/runner/plugin-agent";
import { testRunner, type TestRunner } from "./helpers";

/** The smallest PNG there is: one transparent pixel. */
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

function picture(dir = mkdtempSync(join(tmpdir(), "cleat-pictures-")), bytes = Buffer.from(PIXEL, "base64")) {
  const path = join(dir, "a.png");
  writeFileSync(path, bytes);
  return path;
}

test("aboutFrom keeps the words, on one line and short", () => {
  expect(aboutFrom({ about: "  installer\n failed  " })).toBe("installer failed");
  expect(aboutFrom({ about: "x".repeat(ABOUT_MAX + 10) })).toHaveLength(ABOUT_MAX);
  for (const answer of [null, {}, { about: 3 }, "about"]) expect(aboutFrom(answer)).toBe("");
});

describe("Pictures", () => {
  test("asks the small model with the picture and no tools, once per picture", async () => {
    const calls: AskCall[] = [];
    const pictures = new Pictures(mkdtempSync(join(tmpdir(), "cleat-data-")), { ask: async (call) => (calls.push(call), { about: "cleat installer" }) });
    const path = picture();
    expect(await pictures.read(path)).toBe("cleat installer");
    expect(await pictures.read(path)).toBe("cleat installer");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ tools: [], model: READING_MODEL, images: [path] });
  });
  test("a failure is \"\" and is asked again next time; a picture too large is never sent", async () => {
    let fail = true;
    const lines: string[] = [];
    const calls: AskCall[] = [];
    const pictures = new Pictures(
      mkdtempSync(join(tmpdir(), "cleat-data-")),
      {
        ask: async (call) => {
          calls.push(call);
          if (fail) throw new Error("signed out");
          return { about: "calendar" };
        },
      },
      (line) => lines.push(line),
    );
    const path = picture();
    expect(await pictures.read(path)).toBe("");
    expect(lines).toEqual(["reading a picture: signed out"]);
    fail = false;
    expect(await pictures.read(path)).toBe("calendar");
    const large = picture(undefined, Buffer.alloc(READ_MAX_BYTES + 1));
    expect(await pictures.read(large)).toBe("");
    expect(calls).toHaveLength(2);
  });
});

describe("POST /api/images/read", () => {
  let runner: TestRunner | null = null;
  afterEach(() => {
    runner?.stop();
    runner = null;
  });
  test("reads a picture the runner saved; refuses any other path", async () => {
    runner = testRunner({ naming: { agent: { ask: async () => ({ about: "notch peek" }) } } });
    const { imagePath } = (await (await runner.post("/api/images", { data: PIXEL })).json()) as { imagePath: string };
    const res = await runner.post("/api/images/read", { imagePath });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ about: "notch peek" });
    for (const body of [{ imagePath: "/etc/passwd" }, { imagePath: picture() }, {}]) expect((await runner.post("/api/images/read", body)).status).toBe(400);
  });
  test("with the fake agent, nothing is read", async () => {
    runner = testRunner();
    const { imagePath } = (await (await runner.post("/api/images", { data: PIXEL })).json()) as { imagePath: string };
    expect(await (await runner.post("/api/images/read", { imagePath })).json()).toEqual({ about: "" });
  });
});

test("one read at a time: one waiting when a newer picture comes is passed over, and asked again if wanted", async () => {
  const asked: string[] = [];
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const pictures = new Pictures(mkdtempSync(join(tmpdir(), "cleat-data-")), {
    ask: async (call) => {
      asked.push(call.images![0]!);
      await gate;
      return { about: call.images![0]! };
    },
  });
  const [a, b, c] = [picture(), picture(), picture()];
  const first = pictures.read(a);
  await Bun.sleep(5);
  const reads = [first, pictures.read(b), pictures.read(c)];
  release();
  expect(await Promise.all(reads)).toEqual([a, "", c]);
  expect(asked).toEqual([a, c]);
  expect(await pictures.read(b)).toBe(b);
});

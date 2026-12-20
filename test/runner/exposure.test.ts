// What another site or another user of the computer could reach: pages in a frame, and the data folder.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveClip } from "../../shell/src/clip";
import { loadConfig } from "../../src/runner/config";
import { testRunner } from "./helpers";

const runner = testRunner();
afterAll(() => runner.stop());
const rights = (path: string) => statSync(path).mode & 0o777;

describe("exposure", () => {
  test("no page or asset may be framed by another site", async () => {
    for (const path of ["/", "/prompt", "/dock", "/settings", "/welcome", "/assets/chat.js"]) {
      const res = await runner.get(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
      expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    }
  });

  test("the data folder is the person's only, also one made with wider rights before", () => {
    expect(rights(runner.config.dataDir)).toBe(0o700);
    chmodSync(runner.config.dataDir, 0o755);
    loadConfig(runner.env);
    expect(rights(runner.config.dataDir)).toBe(0o700);
  });

  test("a saved clip is the person's only", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "cleat-clip-")), "cleat");
    const file = saveClip(dir, new Uint8Array([1]));
    expect(existsSync(file)).toBe(true);
    expect(readdirSync(dir)).toHaveLength(1);
    expect([rights(dir), rights(file)]).toEqual([0o700, 0o600]);
  });
});

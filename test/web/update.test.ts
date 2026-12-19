// What the pages say of a new version (src/web/update.js, D0098).
import { expect, test } from "bun:test";
import type { UpdateInfo } from "../../src/shared/protocol";
import { updatePrompt, updateView } from "../../src/web/update.js";

const info = (over: Partial<UpdateInfo> = {}): UpdateInfo => ({ current: "0.2.0", latest: null, available: false, notesUrl: null, status: "idle", error: null, checkedAt: null, ...over });
const out = info({ latest: "0.3.0", available: true, notesUrl: "https://x/", checkedAt: "2026-12-19T00:00:00Z" });

test("About: check, then update, and nothing to press while either is under way", () => {
  expect(updateView(null).action).toBeNull();
  expect(updateView(info())).toMatchObject({ line: "", action: "check" });
  expect(updateView(info({ latest: "0.2.0", checkedAt: "2026-12-19T00:00:00Z" })).line).toBe("You have the newest version.");
  expect(updateView(out)).toMatchObject({ line: "Cleat 0.3.0 is out.", action: "install", label: "Update to 0.3.0", notes: "https://x/" });
  for (const status of ["checking", "installing"] as const) expect(updateView({ ...out, status }).action).toBeNull();
  expect(updateView({ ...out, error: "no" })).toMatchObject({ line: "no", tone: "bad", action: "install" });
});

test("the notch asks about a version until Later, and again for the next one", () => {
  expect(updatePrompt(null, null)).toBeNull();
  expect(updatePrompt(info(), null)).toBeNull();
  expect(updatePrompt(out, null)).toEqual({ text: "Cleat 0.3.0 is out", ask: true });
  expect(updatePrompt(out, "0.3.0")).toBeNull();
  expect(updatePrompt({ ...out, latest: "0.4.0" }, "0.3.0")?.ask).toBe(true);
  expect(updatePrompt({ ...out, status: "installing" }, "0.3.0")).toEqual({ text: "Updating to 0.3.0…", ask: false });
});

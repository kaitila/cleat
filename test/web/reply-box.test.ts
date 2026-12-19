// The reply box's pictures and queue (reply-box.js, D0066): its pure helpers.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const WEB = join(import.meta.dir, "..", "..", "src", "web");
// A plain JavaScript module with no types: imported by a computed path, so tsc leaves it alone.
const { imageNumbers, withoutImage, queuedLabel, takesQueued, sendable, queuePausedNote } = (await import(join(WEB, "reply-box.js"))) as {
  imageNumbers(text: string): Set<number>;
  withoutImage(text: string, n: number): string;
  queuedLabel(item: { prompt: string; images?: string[] }, max?: number): { text: string; pictures: string };
  takesQueued(session: { status: string } | undefined): boolean;
  sendable(session: { status: string } | undefined): boolean;
  queuePausedNote(reason: string): string;
};

describe("pictures in the reply", () => {
  test("the numbers the text names", () => {
    expect([...imageNumbers("see [Image #1] and [Image #3], [Image #1] again")]).toEqual([1, 3]);
    expect(imageNumbers("no pictures").size).toBe(0);
  });
  test("a picture taken out: its token goes, with a space after it, and the later ones move up", () => {
    expect(withoutImage("a [Image #1] b [Image #2] c [Image #3]", 2)).toBe("a [Image #1] b c [Image #2]");
    expect(withoutImage("[Image #1] look", 1)).toBe("look");
    expect(withoutImage("[Image #1][Image #2]", 1)).toBe("[Image #1]");
  });
});

describe("the queue", () => {
  test("a queued reply's line: its words, shortened, and its pictures", () => {
    expect(queuedLabel({ prompt: "fix   the\n tests", images: [] })).toEqual({ text: "fix the tests", pictures: "" });
    expect(queuedLabel({ prompt: "[Image #1] this one", images: ["/a.png"] })).toEqual({ text: "this one", pictures: "1 picture" });
    expect(queuedLabel({ prompt: "[Image #1] [Image #2]", images: ["/a.png", "/b.png"] })).toEqual({ text: "", pictures: "2 pictures" });
    expect(queuedLabel({ prompt: "x".repeat(200) }, 10).text).toBe(`${"x".repeat(9)}…`);
  });
  test("it goes in by itself only when the session is idle; Send now also after a failed turn", () => {
    expect(takesQueued({ status: "idle" })).toBe(true);
    for (const status of ["running", "waiting_approval", "error"]) expect(takesQueued({ status })).toBe(false);
    expect(takesQueued(undefined)).toBe(false);
    expect(sendable({ status: "error" })).toBe(true);
    expect(sendable({ status: "running" })).toBe(false);
  });
  test("why a queue waits", () => {
    expect(queuePausedNote("")).toBe("");
    expect(queuePausedNote("stopped")).toBe("Paused after Stop.");
    expect(queuePausedNote("failed")).toBe("Paused: the last turn didn’t finish.");
    expect(queuePausedNote("the runner is not reachable")).toBe("Paused: the runner is not reachable");
  });
});

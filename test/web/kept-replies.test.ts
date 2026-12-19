// What a reply box held, over a reload (src/web/kept-replies.js): the round trip, and what it refuses.
import { describe, expect, test } from "bun:test";
import { AWAY_MS, packReplies, unpackReplies } from "../../src/web/kept-replies.js";

const none = { pictures: {}, queues: {} };
const queue = { paused: "", items: [{ prompt: "then this [Image #1]", images: ["/data/b.png"] }] };

describe("replies kept over a reload", () => {
  test("the typed text, its pictures and the queue come back as they were", () => {
    const json = packReplies({ texts: [["a", "look [Image #1]"], ["b", "other"]], box: { pictures: { a: ["/data/a.png"] }, queues: { b: queue } }, selected: "a", now: 1000 });
    expect(unpackReplies(json, 2000)).toEqual({ selected: "a", typed: [["a", "look [Image #1]"], ["b", "other"]], pictures: { a: ["/data/a.png"] }, queues: { b: queue } });
  });

  test("a picture that never reached the runner goes, and the rest are numbered again", () => {
    const json = packReplies({ texts: [["a", "one [Image #1] two [Image #2]"]], box: { pictures: { a: [null, "/data/2.png"] }, queues: {} }, now: 1 });
    expect(unpackReplies(json, 2)).toMatchObject({ typed: [["a", "one two [Image #1]"]], pictures: { a: ["/data/2.png"] } });
  });

  test("nothing typed and nothing queued keeps nothing", () => expect(packReplies({ texts: [["a", ""]], box: none, selected: "a" })).toBeNull());

  test("after longer than a reload takes, a queue waits for the person; one paused keeps its reason", () => {
    const box = { pictures: {}, queues: { a: queue, b: { ...queue, paused: "lost" } } };
    const { queues } = unpackReplies(packReplies({ texts: [], box, now: 0 }), AWAY_MS + 1);
    expect([queues.a!.paused, queues.b!.paused]).toEqual(["away", "lost"]);
  });

  test("anything else in its place is nothing", () => {
    const empty = { selected: null, typed: [], pictures: {}, queues: {} };
    for (const json of [null, "", "{", "[]", "7", '{"typed":[1],"queues":{"a":{"items":[{"prompt":1}]}},"pictures":{"a":[2]}}']) expect(unpackReplies(json)).toEqual(empty);
  });
});

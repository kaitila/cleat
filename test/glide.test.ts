// The motion of the site's pages (D0092, D0102): the heavy scroll (site/brand/glide.js), the light in the landing
// page's gallery (site/gallery.js) and its lean toward the pointer (site/lean.js), as plain sums, with no browser.
import { describe, expect, test } from "bun:test";
// @ts-ignore: a page's plain module
import { aim, FEEL, pixels, rest, step, still, wheel } from "../site/brand/glide.js";
// @ts-ignore: a page's plain module
import { FEEL as WALK, light } from "../site/gallery.js";
// @ts-ignore: a page's plain module
import { FEEL as LEAN, notice, spring } from "../site/lean.js";

const PAGE = 800;
type Event = [at: number, dy: number];
/** Plays wheel events into the page at 60 frames a second until it rests; the path it took. */
function play(events: Event[], from = rest(16, 5)) {
  let s = from;
  const path: number[] = [];
  const queue = [...events];
  for (let at = 0; at < 20_000; at += 1000 / 60) {
    while (queue.length && queue[0]![0] <= at) {
      const [when, dy] = queue.shift()!;
      s = wheel(s, { dy: pixels(dy, 0, PAGE), at: when, page: PAGE });
    }
    s = step(s, 1000 / 60, at);
    path.push(s.x);
    if (!queue.length && still(s)) return { s, path };
  }
  throw new Error("it never came to rest");
}
/** A trackpad's swipe: fingers for ~100 ms, then about a second of fading inertia, uneven as real ones are. */
function swipe(start: number, peak: number, dir = 1): Event[] {
  const out: Event[] = [0.1, 0.35, 0.7, 1, 0.95, 0.8].map((f, i) => [start + i * 16, dir * peak * f]);
  for (let i = 0, d = peak * 0.85; d >= 1; i++, d *= 0.93) out.push([start + 96 + i * 16, dir * Math.max(1, Math.round(d * (i % 5 === 3 ? 1.15 : 1)))]);
  return out;
}
const until = (events: Event[], at: number) => events.filter(([t]) => t < at);

describe("the brand page's heavy scroll", () => {
  test("one swipe is one slide, inertia and all, gentle or firm", () => {
    for (const peak of [12, 25, 50, 90]) {
      expect(play(swipe(0, peak)).s.x).toBe(6);
      expect(play(swipe(0, peak, -1)).s.x).toBe(4);
    }
  });
  test("one notch of a mouse's wheel is one slide, whatever the size, and so is a burst", () => {
    for (const dy of [4, 40, 100, 120, 240]) expect(play([[0, dy]]).s.x).toBe(6);
    expect(play([[0, 100], [60, 100], [120, 100]]).s.x).toBe(6);
    expect(pixels(3, 1, PAGE)).toBe(3 * FEEL.LINE);
    expect(pixels(1, 2, PAGE)).toBe(FEEL.MOST);
  });
  test("a long hard flick carries further, never past three, and lands whole", () => {
    const hard: Event[] = Array.from({ length: 30 }, (_, i) => [i * 16, 200]);
    const { s } = play(hard);
    expect(s.x).toBeGreaterThan(6);
    expect(s.x).toBeLessThanOrEqual(8);
    expect(Number.isInteger(s.x)).toBe(true);
  });
  test("a new push while the last one glides or fades is taken at once", () => {
    expect(play([...until(swipe(0, 60), 500), ...swipe(500, 60)]).s.x).toBe(7);
    expect(play([...until(swipe(0, 60), 350), ...swipe(350, 60)]).s.x).toBe(7);
    // And back the other way.
    expect(play([...until(swipe(0, 60), 400), ...swipe(400, 60, -1)]).s.x).toBe(5);
    // Notches a moment apart are a slide each.
    expect(play([[0, 120], [300, 120], [600, 120]]).s.x).toBe(8);
  });
  test("a tiny nudge leans the page and it settles back", () => {
    const { s, path } = play([[0, 3], [16, 5], [32, 6], [48, 4]]);
    expect(s.x).toBe(5);
    expect(Math.max(...path)).toBeGreaterThan(5.001);
    expect(Math.max(...path)).toBeLessThan(5.05);
  });
  test("it holds at both ends", () => {
    for (const [from, dir, end] of [[0, -1, 0], [15, 1, 15]] as const) {
      const { s, path } = play(swipe(0, 80, dir), rest(16, from));
      expect(s.x).toBe(end);
      expect(path.every((x) => x >= 0 && x <= 15)).toBe(true);
    }
    expect(aim(rest(16, 3), Infinity).goal).toBe(15);
  });
  test("it starts slowly, carries, and lands without passing the slide", () => {
    const { path } = play([[0, 120]]);
    const speeds = path.map((x, i) => x - (path[i - 1] ?? 5));
    const fastest = speeds.indexOf(Math.max(...speeds));
    expect(path[3]! - 5).toBeLessThan(0.03);
    expect(fastest).toBeGreaterThan(8);
    expect(Math.max(...path)).toBeLessThanOrEqual(6);
    // Half a second to most of the way, and at rest within a second and a half.
    expect(path.findIndex((x) => x > 5.9) / 60).toBeLessThan(0.9);
    expect(path.length / 60).toBeLessThan(1.8);
  });
});

describe("the landing page's gallery (D0102)", () => {
  const COUNT = 6;
  const rooms = (at: number) => Array.from({ length: COUNT }, (_, i) => light(i, at, COUNT));

  test("at rest one work is in the light, whole, with its wall and its words", () => {
    for (let at = 0; at < COUNT; at++) {
      for (const [i, l] of rooms(at).entries()) {
        expect({ at, i, work: l.work }).toEqual({ at, i, work: i === at ? 1 : 0 });
        expect({ at, i, words: l.words }).toEqual({ at, i, words: i === at ? 1 : 0 });
        // Walls lie over one another: every one up to here is up, and none after.
        expect({ at, i, wall: l.wall }).toEqual({ at, i, wall: i <= at ? 1 : 0 });
      }
    }
  });
  test("two works are never seen through each other, and halfway there is the bare wall", () => {
    for (let at = 0; at <= COUNT - 1; at += 0.01) {
      const seen = rooms(at).map((l) => l.work).sort((a, b) => b - a);
      expect(seen[1]!).toBeLessThan(0.02);
    }
    for (let i = 0; i < COUNT - 1; i++) expect(Math.max(...rooms(i + 0.5).map((l) => l.work))).toBeLessThan(0.02);
  });
  test("nothing jumps: a small step of the page is a small change of the light", () => {
    for (let at = 0; at < COUNT - 1; at += 0.005) {
      const [a, b] = [rooms(at), rooms(at + 0.005)];
      for (const [i, l] of a.entries()) for (const k of ["d", "wall", "work", "words"] as const) expect(Math.abs(l[k] - b[i]![k])).toBeLessThan(0.03);
    }
  });
  test("it is heavier than the brand page, and still lands without passing the room", () => {
    const run = (feel: typeof FEEL) => {
      let s = wheel(rest(COUNT), { dy: 120, at: 0, page: PAGE }, feel);
      const path: number[] = [];
      for (let at = 0; !still(s) && at < 5000; at += 1000 / 60) path.push((s = step(s, 1000 / 60, at, feel)).x);
      return path;
    };
    const [walk, slide] = [run(WALK), run(FEEL)];
    expect(walk.at(-1)).toBe(1);
    expect(Math.max(...walk)).toBeLessThanOrEqual(1);
    expect(walk.length).toBeGreaterThan(slide.length);
    expect(walk.length / 60).toBeLessThan(2.5);
  });
});

describe("the landing page's lean", () => {
  test("the dot leans toward the pointer, never far, and not at all far off", () => {
    const right = notice(2, 0);
    expect(right.x).toBeCloseTo(LEAN.LEAN);
    expect(right.y).toBe(0);
    for (const d of [0.01, 0.5, 1, 3, 5]) expect(Math.hypot(notice(-d, d).x, notice(-d, d).y)).toBeLessThanOrEqual(LEAN.LEAN + 0.001);
    expect(notice(LEAN.REACH + 1, 0)).toEqual({ x: 0, y: 0, swell: 0 });
    expect(notice(0, 0)).toMatchObject({ x: 0, y: 0 });
  });
  test("let go, it passes its place once by a little and comes to rest", () => {
    let s: number[] = [LEAN.LEAN, 0];
    const path = [];
    for (let i = 0; i < 300 && (s[0] || s[1]); i++) path.push((s = spring(s, 0, 16, LEAN.DOT))[0]!);
    expect(s).toEqual([0, 0]);
    expect(Math.min(...path)).toBeLessThan(-0.5);
    expect(Math.min(...path)).toBeGreaterThan(-LEAN.LEAN / 4);
    expect(path.length * 16).toBeLessThan(2000);
  });
});

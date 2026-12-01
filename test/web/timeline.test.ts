// The timeline and the notch's sides (D0060): where a timeline's bars go, and what the dock opens on
// by the side the pointer came from. How they look and behave in a browser: timeline-ui.ts.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { entrySide, islandRect, sideTab } from "../../src/web/dock-state.js";
import { putBody } from "../../src/web/settings-model.js";
import { sideOptions } from "../../src/web/settings-plugins.js";
import { clockIn, DAY_FROM, DAY_TO, layoutTimeline, LEAST, nowAt, timeOf, whenIs } from "../../src/web/timeline.js";

const WEB = join(import.meta.dir, "..", "..", "src", "web");
const source = (file: string) => readFileSync(join(WEB, file), "utf8");
const noComments = (js: string) => js.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const START = Date.parse("2026-11-29T22:00:00Z");
const iso = (hour: number) => new Date(START + hour * 3_600_000).toISOString();
/** An event from one hour of the day to another. */
const ev = (id: string, from: number, to: number, extra: Record<string, unknown> = {}) => ({ id, title: id, start: iso(from), end: iso(to), ...extra });
const day = (events: ReturnType<typeof ev>[], hours = 24) => ({ start: iso(0), end: iso(hours), timeZone: "Europe/Helsinki", events });
/** Another day: nothing of now is on the timeline. */
const ANOTHER_DAY = START - 3_600_000;
const places = (events: ReturnType<typeof ev>[]) => Object.fromEntries(layoutTimeline(day(events), ANOTHER_DAY).bars.map((b) => [b.event.id, [b.at, b.span, b.column, b.columns]]));

describe("a timeline's layout", () => {
  test("a bar is placed by its time and as long as the event", () => {
    expect(places([ev("a", 9.5, 10), ev("b", 13, 15.25)])).toEqual({ a: [9.5, 0.5, 0, 1], b: [13, 2.25, 0, 1] });
  });

  test("events that overlap are side by side; ones that only touch are not", () => {
    expect(places([ev("long", 16, 18), ev("in", 17, 17.5), ev("after", 18, 19)])).toEqual({ long: [16, 2, 0, 2], in: [17, 0.5, 1, 2], after: [18, 1, 0, 1] });
  });

  test("a chain of overlaps is one group, and a column that is free again is used again", () => {
    expect(places([ev("a", 9, 11), ev("b", 10, 12), ev("c", 11, 13), ev("d", 13, 14)])).toEqual({ a: [9, 2, 0, 2], b: [10, 2, 1, 2], c: [11, 2, 0, 2], d: [13, 1, 0, 1] });
    expect(places([ev("x", 9, 10), ev("y", 9, 10), ev("z", 9, 10)])).toEqual({ x: [9, 1, 0, 3], y: [9, 1, 1, 3], z: [9, 1, 2, 3] });
  });

  test("a short event has room for its title, so the next one within it is beside it, and one at the day's end stays in it", () => {
    expect(places([ev("short", 9, 9.1), ev("soon", 9.25, 10)])).toEqual({ short: [9, LEAST, 0, 2], soon: [9.25, 0.75, 1, 2] });
    expect(places([ev("last", 23.9, 24)])).toEqual({ last: [23.5, LEAST, 0, 1] });
  });

  test("all-day events are apart, the part outside the timeline is cut off, and what is wholly outside is left out", () => {
    const events = [ev("trip", 0, 24, { allDay: true }), ev("night", -2, 2), ev("late", 23, 25), ev("before", -3, -1), ev("ends at the start", -1, 0), ev("after", 24, 25), ev("at the start", 0, 0)];
    const layout = layoutTimeline(day(events), ANOTHER_DAY);
    expect(layout.allDay.map((e) => e.id)).toEqual(["trip"]);
    expect(Object.fromEntries(layout.bars.map((b) => [b.event.id, [b.at, b.span]]))).toEqual({ night: [0, 2], "at the start": [0, LEAST], late: [23, 1] });
  });

  test("shows working hours, more when an event or now is outside them, and all of a short timeline", () => {
    const range = (events: ReturnType<typeof ev>[], now = ANOTHER_DAY, hours = 24) => {
      const { from, to } = layoutTimeline(day(events, hours), now);
      return [from, to];
    };
    expect(range([])).toEqual([DAY_FROM, DAY_TO]);
    expect(range([ev("a", 6.5, 7), ev("b", 20, 21.5)])).toEqual([6, 22]);
    expect(range([], START + 21.5 * 3_600_000)).toEqual([DAY_FROM, 22]);
    expect(range([], ANOTHER_DAY, 4)).toEqual([0, 4]);
    // The day the clocks go back has 25 hours.
    expect(range([ev("a", 24, 25)], ANOTHER_DAY, 25)).toEqual([DAY_FROM, 25]);
  });

  test("now, and whether an event is over or on", () => {
    const at = START + 10.5 * 3_600_000;
    expect(nowAt(day([]), at)).toBe(10.5);
    expect(nowAt(day([]), ANOTHER_DAY)).toBeNull();
    expect(nowAt(day([]), START + 24 * 3_600_000)).toBeNull();
    expect([ev("a", 9, 10), ev("b", 10, 11), ev("c", 11, 12), ev("d", 0, 24, { allDay: true })].map((e) => whenIs(e, at))).toEqual(["past", "now", "next", "next"]);
  });

  test("times are in the timeline's zone, or in the plugin's own words", () => {
    expect(clockIn(START, "Europe/Helsinki")).toBe("00:00");
    expect(clockIn(START, "UTC")).toBe("22:00");
    expect(clockIn(START, "Nowhere/Land")).toMatch(/^\d\d:\d\d$/);
    expect(timeOf(ev("a", 9.5, 10), "Europe/Helsinki")).toBe("09:30–10:00");
    expect(timeOf(ev("a", 0, 24, { allDay: true }))).toBe("All day");
    expect(timeOf(ev("a", 9, 10, { meta: "soon" }))).toBe("soon");
  });

  test("a plugin's text is set as text, and a link goes through safeUrl before it becomes one", () => {
    const js = noComments(source("timeline.js"));
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\.html\s*=/);
    // Its details, links included, are plugin-details.js's (plugins.test.ts).
    expect(js).toContain("detailsEl(doc,");
    expect(js).not.toContain(".href = ");
  });
});

describe("the side the pointer enters the notch from", () => {
  const notch = { width: 180, height: 32 };
  const size = islandRect("idle", notch);

  test("is the edge its way in crosses", () => {
    expect(entrySide({ x: -120, y: 10 }, { x: -85, y: 12 }, size)).toBe("left");
    expect(entrySide({ x: 120, y: 10 }, { x: 85, y: 12 }, size)).toBe("right");
    expect(entrySide({ x: 0, y: 60 }, { x: 5, y: 30 }, size)).toBe("below");
    // Along the screen's very top edge.
    expect(entrySide({ x: -300, y: 0 }, { x: -20, y: 0 }, size)).toBe("left");
  });

  test("also for a fast pointer, whose first point on it is far in, near another edge", () => {
    expect(entrySide({ x: -200, y: 5 }, { x: 60, y: 30 }, size)).toBe("left");
    expect(entrySide({ x: 200, y: 5 }, { x: -60, y: 30 }, size)).toBe("right");
    expect(entrySide({ x: -40, y: 200 }, { x: -88, y: 2 }, size)).toBe("below");
  });

  test("diagonally from a lower corner, the edge crossed last", () => {
    // Level with the notch's side long before it is as high as the notch's bottom: in through the bottom.
    expect(entrySide({ x: -100, y: 300 }, { x: -60, y: 20 }, size)).toBe("below");
    // As high as the notch while still well to the left: in through the side.
    expect(entrySide({ x: -300, y: 40 }, { x: -80, y: 10 }, size)).toBe("left");
  });

  test("with no point outside it, the nearest edge", () => {
    expect(entrySide(null, { x: -88, y: 10 }, size)).toBe("left");
    expect(entrySide(null, { x: 88, y: 10 }, size)).toBe("right");
    expect(entrySide(null, { x: 0, y: 30 }, size)).toBe("below");
  });
});

describe("what a side opens", () => {
  const sides = { left: "calendar", right: "crm", below: "sessions" };
  const has = (id: string) => id === "calendar" || id === "crm";

  test("each side its own tab; sessions is the dock's own (null)", () => {
    expect((["left", "right", "below"] as const).map((side) => sideTab(sides, side, { has }))).toEqual(["calendar", "crm", null]);
  });

  test("a peek, a plugin that is off or gone, and settings that aren't known open the sessions", () => {
    expect(sideTab(sides, "left", { peeking: true, has })).toBeNull();
    expect(sideTab(sides, "left", { has: () => false })).toBeNull();
    expect(sideTab(null, "left", { has })).toBeNull();
  });

  test("the dock opens under the pointer through it, after noting the side, and Esc closes an open event first", () => {
    const js = noComments(source("dock.js"));
    expect(js).toContain('const tab = sideTab(sides, side, { peeking: state === "peek", has: deck.has });\n  open();\n  if (tab) deck.show(tab, true);');
    expect(js).toContain('(state === "idle" || state === "peek") && openFromSide(), OPEN_MS)');
    expect(js).toContain('window.addEventListener("pointermove", (e) => point(track(e)));');
    expect(js.indexOf("if (deck.escape()) return;")).toBeGreaterThan(0);
    expect(js.match(/sides = (message\.settings|settings)\?\.notchSides \?\? null;/g)).toHaveLength(2);
  });

  test("Settings offers the sessions and each plugin with a tab, and keeps showing a choice that is off", () => {
    const p = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id.toUpperCase(), enabled: true, error: null, view: true, search: false, ...extra });
    const list = [p("calendar"), p("crm", { enabled: false }), p("broken", { error: "x" })];
    expect(sideOptions(list, "calendar")).toEqual([{ value: "sessions", label: "Sessions" }, { value: "calendar", label: "CALENDAR" }]);
    expect(sideOptions(list, "crm").at(-1)).toEqual({ value: "crm", label: "CRM (off)" });
    expect(sideOptions([], "gone").at(-1)).toEqual({ value: "gone", label: "gone (off)" });
  });

  test("Settings sends the sides it was given, and none to a runner that sent none", () => {
    const state = { theme: "system", permissionMode: "auto", workspaces: [], shell: null, port: 1 };
    expect((putBody({ ...state, notchSides: sides } as never).body as { notchSides?: unknown }).notchSides).toEqual(sides);
    expect("notchSides" in putBody(state as never).body).toBe(false);
  });
});

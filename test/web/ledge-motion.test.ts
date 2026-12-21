// The living mark's keyframes (src/web/ledge-motion.js, docs/design.md "The mark"): what base.css and the
// landing page hold is what the module makes, no part's speed jumps at a pose but where the dot hits the
// ledge, and ledge.js hands over at the moments the module names.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DURATIONS, JOINTS, keyframes, ledgeCss, lqCss, moves, speeds, timing } from "../../src/web/ledge-motion.js";
import { DIVE, SURFACE_RISES } from "../../src/web/ledge.js";

const ROOT = join(import.meta.dir, "..", "..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

/** The speed a cubic-bezier(1/3, a, 2/3, b) leaves its start and reaches its end with, per unit of progress. */
const ends = (bz: number[]) => [bz[1]! * 3, (1 - bz[3]!) * 3];

describe("the living mark's keyframes", () => {
  test("base.css and site/mark.css hold what ledge-motion.js makes", () => {
    for (const line of ledgeCss().split("\n")) expect(read("src/web/base.css")).toContain(line);
    for (const line of lqCss().split("\n")) expect(read("site/mark.css")).toContain(line);
  });

  test("each move lasts what its token says", () => {
    const css = read("src/web/base.css");
    expect(css).toContain(`--dur-dives: ${DURATIONS.dives}ms;`);
    expect(css).toContain(`--dur-drop-in: ${DURATIONS.drop}ms;`);
    expect(css).toContain(`--dur-buoy: ${DURATIONS.buoy}ms;`);
    expect(css).toContain(`--dur-surface: ${DURATIONS.surface}ms;`);
    expect(css).toContain(`--dur-rise: ${DURATIONS.rise}ms;`);
  });

  test("no speed jumps at a pose: what a part comes in with, it leaves with, but for a hit on the ledge", () => {
    const jumps: string[] = [];
    for (const track of Object.values(moves()).flat()) {
      const sp = speeds(track);
      const k = track.keys;
      for (let i = 0; i < k.length; i++) {
        if (k[i]!.s === "hit") continue;
        // The speed on each side as the browser draws it, from the bezier written down, per component.
        const before = i > 0 ? timing(track, i - 1, sp) : null;
        const after = i < k.length - 1 ? timing(track, i, sp) : null;
        for (let c = 0; c < k[i]!.v.length; c++) {
          const v = (j: number, bz: number[] | null, end: 0 | 1) => {
            if (!bz) return 0;
            const dt = (k[j + 1]!.t - k[j]!.t) / 1000;
            return ((k[j + 1]!.v[c]! - k[j]!.v[c]!) / dt) * ends(bz)[end]!;
          };
          const into = i > 0 ? v(i - 1, before, 1) : 0;
          const out = i < k.length - 1 ? v(i, after, 0) : 0;
          // A part born at its hit, or out of nothing, may start at the speed it was given.
          if (k[i]!.s !== undefined && i === 0) continue;
          // Cuts (keys a millisecond apart) are jumps while unseen.
          if ((i > 0 && k[i]!.t - k[i - 1]!.t <= 2) || (i < k.length - 1 && k[i + 1]!.t - k[i]!.t <= 2)) continue;
          const scale = track.prop === "translate" ? 4 : 0.06;
          if (Math.abs(into - out) > scale) jumps.push(`${track.name} at ${k[i]!.t}ms: ${into.toFixed(2)} -> ${out.toFixed(2)}`);
        }
      }
    }
    expect(jumps).toEqual([]);
  });

  test("a pose is never passed: a bezier between two poses goes past neither, but where it is thrown", () => {
    for (const track of Object.values(moves()).flat()) {
      const sp = speeds(track);
      for (let i = 0; i < track.keys.length - 1; i++) {
        const bz = timing(track, i, sp);
        if (!bz || track.keys[i]!.s !== undefined || track.keys[i + 1]!.s !== undefined) continue;
        expect({ name: track.name, at: track.keys[i]!.t, a: bz[1]! >= -0.001 && bz[1]! <= 1.001, b: bz[3]! >= -0.001 && bz[3]! <= 1.001 }).toEqual({ name: track.name, at: track.keys[i]!.t, a: true, b: true });
      }
    }
  });

  test("ledge.js waits for the moments ledge-motion.js names", () => {
    expect(DIVE).toEqual({ length: DURATIONS.dives, ...JOINTS.dives });
    expect(SURFACE_RISES).toBe(JOINTS.surface.rises);
  });

  test("the dive's surfacing is the surface's, moment for moment, so one can become the other under the ledge", () => {
    const { dives, surface } = moves();
    const shift = JOINTS.dives.under[1] - JOINTS.surface.rises;
    for (const part of ["y", "bead", "bead-y", "l2", "l2-at", "r2", "r2-at", "swell"]) {
      const a = dives.find((t) => t.name === `ledge-dive-${part}`)!;
      const b = surface.find((t) => t.name === `ledge-surface-${part}`)!;
      const late = a.keys.filter((k) => k.t >= JOINTS.dives.under[1] - JOINTS.surface.rises);
      expect({ part, keys: late.map((k) => [k.t - shift, k.v]) }).toEqual({ part, keys: b.keys.map((k) => [k.t, k.v]) });
    }
  });
});

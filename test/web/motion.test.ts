// The springs (src/web/motion.js) and the motion tokens base.css holds from them (docs/design.md,
// "Motion"): the maths, that the pasted tokens are what the module makes, and that the snip and the
// pop-up move only on those tokens and turn them into plain fades for prefers-reduced-motion.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { position, REST, SAMPLES, settleTime, springCurve, SPRINGS, springTokens } from "../../src/web/motion.js";

const WEB = join(import.meta.dir, "..", "..", "src", "web");
const read = (file: string) => readFileSync(join(WEB, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const base = read("base.css");

/** The largest value the spring reaches in its first second. */
function peak(spring: { stiffness: number; damping: number }): number {
  let max = 0;
  for (let t = 0; t <= 1; t += 0.0005) max = Math.max(max, position(spring, t));
  return max;
}

describe("a spring", () => {
  test("starts at 0 at rest and ends at 1", () => {
    for (const spring of Object.values(SPRINGS)) {
      expect(position(spring, 0)).toBeCloseTo(0, 10);
      expect(position(spring, 5)).toBeCloseTo(1, 6);
    }
  });

  test("starts still: it leaves 0 slowly, with no jump", () => {
    for (const spring of Object.values(SPRINGS)) expect(position(spring, 0.001)).toBeLessThan(0.001);
  });

  test("critical and overdamped springs are continuous with the underdamped one", () => {
    const at = (damping: number) => position({ stiffness: 400, damping }, 0.05);
    expect(at(40)).toBeCloseTo(at(39.999), 4);
    expect(at(40)).toBeCloseTo(at(40.001), 4);
    // Overdamped: never past 1.
    expect(peak({ stiffness: 400, damping: 80 })).toBeLessThanOrEqual(1);
  });

  test("nothing bounces (D0093): no spring passes its end by 1%, but the island's, a droplet, by under 4%", () => {
    for (const name of ["gentle", "bouncy", "soft"] as const) expect(peak(SPRINGS[name])).toBeLessThan(1.01);
    expect(peak(SPRINGS.snappy)).toBeLessThan(1.002);
    expect(peak(SPRINGS.drop)).toBeGreaterThan(1.02);
    expect(peak(SPRINGS.drop)).toBeLessThan(1.04);
  });

  test("the drop is the island's alone", () => {
    for (const file of ["base.css", "chat.css", "prompt.css", "settings.css", "snip.css"]) expect(read(file).replace(/--(?:ease|dur)-drop:[^;]*;/g, "")).not.toMatch(/var\(--(?:ease|dur)-drop\)/);
    for (const [, value] of read("dock.css").matchAll(/([^;{}]*var\(--ease-drop\)[^;{}]*)/g)) expect(value).toMatch(/--island-[wh] /);
  });

  test("settles, and stays settled, within REST after its settle time", () => {
    for (const spring of Object.values(SPRINGS)) {
      const t = settleTime(spring);
      for (let s = t; s < t + 1; s += 0.001) expect(Math.abs(position(spring, s) - 1)).toBeLessThanOrEqual(REST);
      expect(Math.abs(position(spring, t - 0.002) - 1)).toBeGreaterThan(REST);
    }
  });

  test("snappy is the quickest", () => {
    expect(springCurve(SPRINGS.snappy).ms).toBeLessThan(springCurve(SPRINGS.gentle).ms);
    // And none keeps a person waiting.
    for (const spring of Object.values(SPRINGS)) expect(springCurve(spring).ms).toBeLessThan(600);
    for (const spring of Object.values(SPRINGS)) expect(springCurve(spring).ms).toBeGreaterThanOrEqual(springCurve(SPRINGS.snappy).ms);
  });
});

describe("its curve", () => {
  test("is a CSS linear() from 0 to 1 with evenly spaced points to three decimals", () => {
    for (const spring of Object.values(SPRINGS)) {
      const { points, css, ms } = springCurve(spring);
      expect(points).toHaveLength(SAMPLES + 1);
      expect(points[0]).toBe(0);
      expect(points.at(-1)).toBe(1);
      for (const p of points) expect(Number(p.toFixed(3))).toBe(p);
      expect(css).toBe(`linear(${points.join(", ")})`);
      expect(ms % 10).toBe(0);
      // Each point is where the spring is at its share of the duration.
      expect(points[SAMPLES / 2]).toBeCloseTo(position(spring, ms / 2000), 3);
    }
  });

  test("a softer spring settles later", () => {
    expect(settleTime({ stiffness: 200, damping: 12 })).toBeGreaterThan(settleTime({ stiffness: 200, damping: 28 }));
  });
});

describe("the motion tokens", () => {
  const root = base.slice(base.indexOf(":root"), base.indexOf("}", base.indexOf(":root")));

  test("base.css holds exactly the curves and durations motion.js makes (paste `bun src/web/motion.js`)", () => {
    for (const line of springTokens()) expect(root).toContain(line);
    expect(Object.keys(SPRINGS).sort()).toEqual(["bouncy", "drop", "gentle", "snappy", "soft"]);
    expect(springTokens()).toHaveLength(10);
  });

  test("there are fade and travel tokens to go with them", () => {
    for (const token of ["--dur-fade", "--dur-out", "--rise", "--pop"]) expect(root).toMatch(new RegExp(`${token}:`));
  });

  test("prefers-reduced-motion makes them plain fades: no travel, no pop, linear, short", () => {
    const reduced = [...base.matchAll(/@media \(prefers-reduced-motion: reduce\) \{\s*:root \{([^}]*)\}/g)].map((m) => m[1]!).join("");
    expect(reduced).toMatch(/--rise:\s*0px;/);
    expect(reduced).toMatch(/--pop:\s*1;/);
    for (const name of Object.keys(SPRINGS)) {
      expect(reduced).toMatch(new RegExp(`--ease-${name}:\\s*linear;`));
      expect(reduced).toMatch(new RegExp(`--dur-${name}:\\s*var\\(--dur-fade\\);`));
    }
  });

  for (const file of ["snip.css", "prompt.css"]) {
    const css = read(file);
    const motion = [...css.matchAll(/(?:^|[;{\s])((?:animation|transition)(?:-[a-z-]+)?)\s*:\s*([^;{}]+)/g)].map((m) => ({ property: m[1]!, value: m[2]!.trim() }));

    test(`${file} moves only on the motion tokens`, () => {
      expect(motion.length).toBeGreaterThan(2);
      for (const { property, value } of motion) {
        // No easing of its own: a spring token, the fade's --ease, or linear.
        expect({ property, value, ok: !/cubic-bezier|steps\(|\bease(?:-in|-out|-in-out)?\b(?![-)])|linear\(/.test(value) }).toEqual({ property, value, ok: true });
        if (/^(?:animation|transition)$/.test(property) && value !== "none") expect({ value, ok: /var\(--(?:dur|motion)/.test(value) }).toEqual({ value, ok: true });
      }
      expect(css).toMatch(/var\(--ease-(?:gentle|bouncy|soft|snappy)\)/);
    });

    // Colour changes on hover keep their 150ms --motion fade (docs/design.md); what moves is these two.
    test(`${file} animates transform and opacity only (and a fade clears a blur), and moves only on a spring`, () => {
      for (const [name, body] of [...css.matchAll(/@keyframes ([a-z-]+) \{([^@]*?)\}\s*\}/g)].map((m) => [m[1]!, m[2]!])) {
        for (const [, property] of body!.matchAll(/([a-z-]+)\s*:/g)) expect({ name, property, ok: ["transform", "opacity"].includes(property!) || (name === "fade-in" && property === "filter") }).toEqual({ name, property, ok: true });
      }
      for (const { property, value } of motion.filter((m) => m.property.startsWith("transition") && /var\(--(?:dur|ease)-/.test(m.value))) {
        // The pop-up's row for the session a task goes on with (D0099): its height, and that it stays drawn while it fades out.
        const row = file === "prompt.css" ? ["height", "display", "background-color", "box-shadow"] : [];
        for (const what of value.split(",").map((part) => part.trim().split(/\s+/)[0]!)) expect({ property, what, ok: ["transform", "opacity", ...row].includes(what) || /^var\(/.test(what) }).toEqual({ property, what, ok: true });
      }
    });

    test(`${file} animates a height in one place at most: the row under the pop-up's field`, () => {
      const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /transition:[^;]*\bheight\b/.test(m[2]!)).map((m) => m[1]!.trim());
      expect(rules).toEqual(file === "prompt.css" ? [".onward", ".onward:has(.route:not([hidden]))"] : []);
    });

    test(`${file} keeps only plain fades for prefers-reduced-motion`, () => {
      const block = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
      expect(block.length).toBeGreaterThan(0);
      const names = [...block.matchAll(/animation:\s*([a-z-]+)/g)].map((m) => m[1]!);
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) expect(name).toMatch(/^(?:fade-in|fade-out|dim-in)$/);
      expect(block).not.toMatch(/var\(--ease-/);
    });
  }
});

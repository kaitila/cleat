// The motion system's springs as CSS linear() curves (docs/design.md, "Motion"). A spring here is
// a unit mass on a spring of `stiffness`, slowed by `damping`, let go at 0 and pulled to 1; its
// curve is where it is over time, sampled evenly, and its duration is when it has come to rest.
// base.css holds the results as tokens: `bun src/web/motion.js` prints them, to paste there, and
// test/web/motion.test.ts fails when the two differ. Pages don't load this file.

/** How close to 1, and for good, the spring must be to count as at rest: a 40px move is then within 0.2px. */
export const REST = 0.005;
/** Samples per curve: one about every 10ms, close enough that the polyline reads as the curve. */
export const SAMPLES = 40;

/**
 * The springs, by name: stiffness and damping with a mass of 1. The app is still water (D0093): what
 * moves arrives and is at rest, so none but the island's passes its end by more than one per cent.
 * - gentle: near critical; things that slide without fuss.
 * - snappy: critical in effect (under 0.2%); quick answers to a key or a click.
 * - bouncy: under 1%; opening and arriving. Its name is older than the calm: it bounced until D0093.
 * - soft: under 1%, quicker; closing, gathering back.
 * - drop: under 4%; the dock's island alone, which grows out of the notch as a droplet does.
 */
export const SPRINGS = {
  gentle: { stiffness: 300, damping: 30 },
  snappy: { stiffness: 900, damping: 54 },
  bouncy: { stiffness: 170, damping: 22 },
  soft: { stiffness: 399, damping: 33.75 },
  drop: { stiffness: 230, damping: 22 },
};

/** Where the spring is at `t` seconds: 0 at the start, 1 at rest. Exact, for any damping. */
export function position({ stiffness, damping }, t) {
  const w0 = Math.sqrt(stiffness);
  const zeta = damping / (2 * w0);
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
  }
  if (zeta === 1) return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  // Overdamped: two decays.
  const s = w0 * Math.sqrt(zeta * zeta - 1);
  const r1 = -zeta * w0 + s;
  const r2 = -zeta * w0 - s;
  return 1 - (r1 * Math.exp(r2 * t) - r2 * Math.exp(r1 * t)) / (r1 - r2);
}

/** The time in seconds after which the spring stays within REST of 1, to the millisecond. */
export function settleTime(spring, rest = REST) {
  const step = 0.001;
  let last = 0;
  // Ten seconds is far beyond any spring worth drawing.
  for (let t = 0; t <= 10; t += step) if (Math.abs(position(spring, t) - 1) > rest) last = t;
  return Math.round((last + step) * 1000) / 1000;
}

/**
 * A spring as a CSS easing: `linear(0, …, 1)` with SAMPLES evenly spaced points over its settle
 * time, each to three decimals, and that time in whole milliseconds (rounded up to ten).
 */
export function springCurve(spring, samples = SAMPLES) {
  const ms = Math.ceil((settleTime(spring) * 1000) / 10) * 10;
  const points = [];
  for (let i = 0; i <= samples; i++) {
    const p = i === samples ? 1 : position(spring, (ms / 1000) * (i / samples));
    points.push(Number(p.toFixed(3)));
  }
  return { points, ms, css: `linear(${points.join(", ")})` };
}

/** The tokens base.css holds: `--ease-<name>` and `--dur-<name>` for each spring. */
export function springTokens(springs = SPRINGS) {
  return Object.entries(springs).flatMap(([name, spring]) => {
    const { css, ms } = springCurve(spring);
    return [`--ease-${name}: ${css};`, `--dur-${name}: ${ms}ms;`];
  });
}

if (import.meta.main) console.log(springTokens().map((l) => `  ${l}`).join("\n"));

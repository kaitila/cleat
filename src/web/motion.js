// The motion system's springs as CSS linear() curves (docs/design.md, "Motion"). A spring here is
// a unit mass on a spring of `stiffness`, slowed by `damping`, let go at 0 and pulled to 1; its
// curve is where it is over time, sampled evenly, and its duration is when it has come to rest.
// base.css holds the results as tokens: `bun src/web/motion.js` prints them, to paste there, and
// test/web/motion.test.ts fails when the two differ. Pages take only what they need to turn a move
// that is cut short (gone.js): the same springs set off at the speed the move had (setOff), never the
// tokens, which stay the springs let go at rest.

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

/**
 * Where the spring is at `t` seconds: 0 at the start, 1 at rest. Exact, for any damping. `v0`: how
 * fast it is already going at the start, in its whole way per second (towards 1 when positive); at
 * rest by default.
 */
export function position({ stiffness, damping }, t, v0 = 0) {
  const w0 = Math.sqrt(stiffness);
  const zeta = damping / (2 * w0);
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0 - v0) / wd) * Math.sin(wd * t));
  }
  if (zeta === 1) return 1 - Math.exp(-w0 * t) * (1 + (w0 - v0) * t);
  // Overdamped: two decays.
  const s = w0 * Math.sqrt(zeta * zeta - 1);
  const r1 = -zeta * w0 + s;
  const r2 = -zeta * w0 - s;
  const c1 = (v0 + r2) / (r1 - r2);
  return 1 + c1 * Math.exp(r1 * t) - (1 + c1) * Math.exp(r2 * t);
}

/** The time in seconds after which the spring stays within REST of 1, to the millisecond. */
export function settleTime(spring, rest = REST, v0 = 0) {
  const step = 0.001;
  let last = 0;
  // Ten seconds is far beyond any spring worth drawing.
  for (let t = 0; t <= 10; t += step) if (Math.abs(position(spring, t, v0) - 1) > rest) last = t;
  return Math.round((last + step) * 1000) / 1000;
}

/**
 * A spring as a CSS easing: `linear(0, …, 1)` with SAMPLES evenly spaced points over its settle
 * time, each to three decimals, and that time in whole milliseconds (rounded up to ten). `v0`: set
 * off at that speed (position) rather than at rest.
 */
export function springCurve(spring, samples = SAMPLES, v0 = 0) {
  const ms = Math.ceil((settleTime(spring, REST, v0) * 1000) / 10) * 10;
  const points = [];
  for (let i = 0; i <= samples; i++) {
    const p = i === samples ? 1 : position(spring, (ms / 1000) * (i / samples), v0);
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

// ---------- a move cut short: set off again at the speed it had ----------

/** Speeds are kept to a quarter of the way per second (a few px/s on a row, so no kink is seen) and at most this many ways a second. */
const STEPS = 4;
const FASTEST = 40;
const setOffs = new Map();

/**
 * The spring `name` set off at `v0` (its whole way per second, towards its end when positive) as WAAPI
 * timing, `{ easing, duration }`: for a move that takes over from one cut short, so it goes on at the
 * speed that one had instead of from rest. Made when first asked for, then kept, by speed to a
 * quarter. Null when that speed is nothing: the spring's own token is the curve then.
 */
export function setOff(name, v0) {
  const spring = SPRINGS[name];
  const q = Math.round(Math.max(-FASTEST, Math.min(FASTEST, v0)) * STEPS) / STEPS;
  if (!spring || !q) return null;
  const key = `${name} ${q}`;
  if (!setOffs.has(key)) {
    // About one point every 10ms however long it takes, as the tokens have.
    const ms = Math.ceil((settleTime(spring, REST, q) * 1000) / 10) * 10;
    const { css } = springCurve(spring, Math.max(SAMPLES, Math.ceil(ms / 10)), q);
    setOffs.set(key, { easing: css, duration: ms });
  }
  return setOffs.get(key);
}

/**
 * A `linear()` easing's stops as [input, output] pairs, the inputs filled in as CSS does (missing ones
 * evenly between their neighbours; none before one already given): its own points or the browser's
 * serialisation of them, with percentages. Null for any other easing.
 */
export function linearStops(easing) {
  const m = /^\s*linear\((.*)\)\s*$/.exec(easing ?? "");
  if (!m) return null;
  const stops = [];
  for (const part of m[1].split(",")) {
    const [value, ...at] = part.trim().split(/\s+/);
    const y = Number(value);
    if (!Number.isFinite(y)) return null;
    if (at.length === 0) stops.push([null, y]);
    for (const a of at) stops.push([parseFloat(a) / 100, y]);
  }
  if (stops.length < 2) return null;
  stops[0][0] ??= 0;
  let most = 0;
  for (const s of stops) if (s[0] !== null) most = Math.max(most, s[0]);
  stops[stops.length - 1][0] ??= Math.max(1, most);
  most = -Infinity;
  for (const s of stops) if (s[0] !== null) s[0] = most = Math.max(most, s[0]);
  for (let i = 1; i < stops.length; i++) {
    if (stops[i][0] !== null) continue;
    let j = i;
    while (stops[j][0] === null) j++;
    const from = stops[i - 1][0];
    for (let k = i; k < j; k++) stops[k][0] = from + ((stops[j][0] - from) * (k - i + 1)) / (j - i + 1);
  }
  return stops;
}

/** Where a `linear()` easing is at progress `p` (0 to 1) and how steeply it goes there: `{ value, slope }`. Null for any other easing. */
export function easeAt(easing, p) {
  const stops = linearStops(easing);
  if (!stops) return null;
  if (p <= stops[0][0]) return { value: stops[0][1], slope: 0 };
  for (let i = 1; i < stops.length; i++) {
    const [x1, y1] = stops[i];
    if (p > x1) continue;
    const [x0, y0] = stops[i - 1];
    const slope = x1 > x0 ? (y1 - y0) / (x1 - x0) : 0;
    return { value: y0 + slope * (p - x0), slope };
  }
  return { value: stops[stops.length - 1][1], slope: 0 };
}

let tokenStops = null;
/**
 * Which spring of SPRINGS an easing is, its token as written or as the browser gives it back; null for
 * any other (a curve set off at a speed, a plain `linear` under reduced motion, a cubic-bezier).
 */
export function springOf(easing) {
  const stops = linearStops(easing);
  if (!stops) return null;
  tokenStops ??= Object.entries(SPRINGS).map(([name, spring]) => [name, springCurve(spring).points]);
  for (const [name, points] of tokenStops) if (points.length === stops.length && points.every((y, i) => Math.abs(y - stops[i][1]) < 1e-6)) return name;
  return null;
}

if (import.meta.main) console.log(springTokens().map((l) => `  ${l}`).join("\n"));

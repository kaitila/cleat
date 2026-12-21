// The living mark's moves as keyframes whose speed never jumps (docs/design.md, "The mark"). A move is
// written here as tracks: one property of one part, and the poses it passes through, each at its moment.
// Between two poses the part moves along a cubic Hermite curve, written as the cubic-bezier(1/3, a, 2/3, b)
// that is exactly that curve, so the speed it leaves a pose with is the speed it came in with. A pose's
// speed is found from its neighbours (Fritsch and Carlson's monotone rule: still at a turning point, never
// past a pose) unless the track gives it. The one jump allowed is a hit: a falling dot stops on the ledge.
//
// Each direction a part moves in has a track of its own where it matters, so a hop can arc: the dot's
// sideways move and its width are on the <g class="ledge-fly"> round it, its fall and its height on the
// dot itself, as `translate` and `scale` (which a page composes with a lean or a resting `transform`).
//
// base.css holds the app's keyframes (ledge-*) and site/mark.css the landing page's (lq-*, the dive
// alone): `bun src/web/ledge-motion.js` prints both, to paste there, and test/web/ledge-motion.test.ts
// fails when they differ or a speed jumps. Pages don't load this file.

/** How long each move is, in ms: the same as base.css's --dur-* tokens. */
export const DURATIONS = { dives: 5200, drop: 1560, buoy: 3000, surface: 1200, rise: 600 };

/** Moments the hand-over in ledge.js waits for (ms into a move): when the dot is at rest, or under. */
export const JOINTS = {
  /** A dive rests until it crouches, and again once it has surfaced. */
  dives: { leaves: 260, under: [1250, 1821], rests: 2890 },
  /** The drop is over: its ripples too. */
  drop: { rests: 1560 },
  /** The surface's dot comes up from under the ledge here, as a dive's does at `dives.under[1]`. */
  surface: { rises: 105, rests: 1172 },
};

const R = (n) => Math.round(n * 1000) / 1000;
const num = (n) => {
  const s = String(R(n));
  return s.replace(/^(-?)0\./, "$1.");
};

/**
 * One track: `name` (its @keyframes), `prop` ("translate", "scale" or "opacity"), `dur` (ms), and `keys`:
 * [ms, value, speed?] with value a number or [a, b] and speed in units per second ("hit" for a stop on
 * landing: in, the speed the fall had; out, still). Before its first key and after its last a track holds.
 */
function track(name, prop, dur, keys) {
  return { name, prop, dur, keys: keys.map(([t, v, s]) => ({ t, v: Array.isArray(v) ? v : prop === "scale" ? [v, v] : [v], s })) };
}

/** Each pose's speed, per component, coming in and going out. */
export function speeds(tr) {
  const k = tr.keys;
  const n = k[0].v.length;
  const slope = (i, j, c) => (k[j].v[c] - k[i].v[c]) / ((k[j].t - k[i].t) / 1000);
  // A cut (two keys a millisecond apart) is a jump while hidden: it carries no speed.
  const cut = (i) => k[i + 1].t - k[i].t <= 2;
  return k.map((key, i) => {
    const out = [], inn = [];
    for (let c = 0; c < n; c++) {
      const given = Array.isArray(key.s) ? key.s[c] : key.s;
      let v;
      if (typeof given === "number") v = given;
      else if (i === 0 || i === k.length - 1 || cut(i - 1) || cut(i)) v = 0;
      else {
        const d0 = slope(i - 1, i, c), d1 = slope(i, i + 1, c);
        if (d0 * d1 <= 0) v = 0;
        else {
          const h0 = k[i].t - k[i - 1].t, h1 = k[i + 1].t - k[i].t;
          const w1 = 2 * h1 + h0, w2 = h1 + 2 * h0;
          v = (w1 + w2) / (w1 / d0 + w2 / d1);
        }
      }
      // A hit: it comes in at the fall's speed and goes out still.
      if (given === "hit") {
        inn.push(i > 0 ? 2 * slope(i - 1, i, c) : 0);
        out.push(0);
      } else {
        inn.push(v);
        out.push(v);
      }
    }
    return { in: inn, out };
  });
}

/** The cubic-bezier between key i and i+1: the Hermite curve of the component that moves most. */
export function timing(tr, i, sp = speeds(tr)) {
  const a = tr.keys[i], b = tr.keys[i + 1];
  const dt = (b.t - a.t) / 1000;
  let c = 0;
  for (let j = 1; j < a.v.length; j++) if (Math.abs(b.v[j] - a.v[j]) > Math.abs(b.v[c] - a.v[c])) c = j;
  const d = b.v[c] - a.v[c];
  if (b.t - a.t <= 2 || d === 0) return null;
  return [1 / 3, (sp[i].out[c] * dt) / (3 * d), 2 / 3, 1 - (sp[i + 1].in[c] * dt) / (3 * d)];
}

const value = (prop, v) => (prop === "translate" ? `translate: ${num(v[0])}px ${num(v[1] ?? 0)}px` : prop === "scale" ? `scale: ${num(v[0])} ${num(v[1])}` : `opacity: ${num(v[0])}`);
const pct = (t, dur) => `${R((t / dur) * 100).toFixed(3).replace(/\.?0+$/, "")}%`;

/** A track as one @keyframes rule. */
export function keyframes(tr, name = tr.name) {
  const sp = speeds(tr);
  const k = tr.keys;
  const parts = [];
  for (let i = 0; i < k.length; i++) {
    const at = [pct(k[i].t, tr.dur)];
    if (i === 0 && k[i].t > 0) at.unshift("0%");
    if (i === k.length - 1 && k[i].t < tr.dur) at.push("100%");
    const bz = i < k.length - 1 ? timing(tr, i, sp) : null;
    const ease = bz ? `; animation-timing-function: cubic-bezier(${bz.map(num).join(", ")})` : i < k.length - 1 ? "; animation-timing-function: linear" : "";
    parts.push(`${at.join(", ")} { ${value(tr.prop, k[i].v)}${ease}; }`);
  }
  return `@keyframes ${name} { ${parts.join(" ")} }`;
}

// ---------- the moves ----------

/** The dot coming up out of the ledge, from `s` ms (the moment it starts up from under): its own four
    tracks, the swell that lifts it, the bead that pinches off its neck and the two ripples it sends out. */
function surfacing(move, dur, s) {
  const at = (ms) => s + ms;
  return [
    track(`ledge-${move}-x`, "translate", dur, [[at(-1), [-16, 0]], [at(0), [-2, 0]], [at(415), [0, 0]]]),
    track(`ledge-${move}-w`, "scale", dur, [[at(-1), [0.95, 1]], [at(0), [0.2, 1]], [at(207), [0.55, 1]], [at(415), [0.78, 1]], [at(571), [0.93, 1]], [at(701), [1.08, 1]], [at(831), [0.95, 1]], [at(935), [1.03, 1]], [at(1039), [1, 1]]]),
    track(`ledge-${move}-y`, "translate", dur, [[at(0), [0, 20]], [at(207), [0, 14]], [at(415), [0, 4]], [at(571), [0, -8]], [at(701), [0, -3]], [at(831), [0, 0]]]),
    track(`ledge-${move}-h`, "scale", dur, [[at(-1), [1, 0]], [at(0), [1, 0.12]], [at(207), [1, 0.52]], [at(415), [1, 1.22]], [at(571), [1, 1.1]], [at(701), [1, 0.92]], [at(831), [1, 1.05]], [at(935), [1, 0.97]], [at(1039), [1, 1]]]),
    track(`ledge-${move}-swell`, "scale", dur, [[at(-105), 0], [at(103), 0.55], [at(311), 0.83], [at(441), 0.55], [at(571), 0]]),
    track(`ledge-${move}-bead-y`, "translate", dur, [[at(285), [0, 14]], [at(337), [0, 13]], [at(441), [0, 9]], [at(571), [0, 18]], [at(623), [0, 22]]]),
    track(`ledge-${move}-bead`, "scale", dur, [[at(285), 0], [at(337), 0.9], [at(441), 1], [at(571), 0.7], [at(623), 0]]),
    ...[-1, 1].map((side) => track(`ledge-${move}-${side < 0 ? "l" : "r"}2-at`, "translate", dur, [[at(571), [side, -5.3]], [at(649), [3 * side, -5.5]], [at(857), [10 * side, -6.5]], [at(1065), [15 * side, -7]]])),
    ...[-1, 1].map((side) => track(`ledge-${move}-${side < 0 ? "l" : "r"}2`, "scale", dur, [[at(571), [0, 0]], [at(649), [0.58, 0.55]], [at(857), [0.44, 0.42]], [at(1065), [0, 0]]])),
  ];
}

/** Every track of every move, by move. */
export function moves() {
  const D = DURATIONS;
  // ---- dives: rests, crouches, hops left onto the ledge, melts into it, and comes up where it was ----
  const dive = surfacing("dive", D.dives, JOINTS.dives.under[1]);
  // The hop: the sideways move from the crouch to the water, eased at both ends, as the dot's x.
  dive[0] = track("ledge-dive-x", "translate", D.dives, [[360, [0, 0]], [800, [-16, 0]], [1820, [-16, 0]], [1821, [-2, 0]], [2236, [0, 0]]]);
  dive[1] = track("ledge-dive-w", "scale", D.dives, [[260, [1, 1]], [360, [1.07, 1]], [450, [0.95, 1]], [620, [1, 1]], [800, [1, 1]], [1070, [1.08, 1]], [1250, [0.95, 1]], [1820, [0.95, 1]], ...dive[1].keys.slice(1).map((k) => [k.t, k.v])]);
  dive[2] = track("ledge-dive-y", "translate", D.dives, [[360, [0, 0]], [540, [0, -12]], [780, [0, 10]], [1100, [0, 26]], [1250, [0, 20]], ...dive[2].keys.map((k) => [k.t, k.v])]);
  dive[3] = track("ledge-dive-h", "scale", D.dives, [[260, [1, 1]], [360, [1, 0.92]], [450, [1, 1.08]], [620, [1, 1]], [780, [1, 1]], [900, [1, 0.62]], [1070, [1, 0.3]], [1250, [1, 0]], [1820, [1, 0]], ...dive[3].keys.slice(1).map((k) => [k.t, k.v])]);
  // The ledge gives under the dot, and the first ripples run out from where it went in.
  dive.push(
    track("ledge-dive-sag", "translate", D.dives, [[780, [0, 0]], [910, [0, 1.5]], [1145, [0, -0.5]], [1350, [0, 0]]]),
    track("ledge-dive-sag-h", "scale", D.dives, [[780, [1, 1]], [910, [1, 0.92]], [1145, [1, 1]]]),
    ...[-1, 1].map((side) => track(`ledge-dive-${side < 0 ? "l" : "r"}1-at`, "translate", D.dives, [[832, [-16, -4.9]], [936, [-16 + 5 * side, -5.5]], [1248, [-16 + 14 * side, -6.5]], [1560, [-16 + 21 * side, -7]]])),
    ...[-1, 1].map((side) => track(`ledge-dive-${side < 0 ? "l" : "r"}1`, "scale", D.dives, [[832, [0, 0]], [936, [0.8, 0.62]], [1248, [0.6, 0.47]], [1560, [0, 0]]])),
  );

  // ---- surface: a result comes up, in sea: the dive's own surfacing, from under ----
  const surface = surfacing("surface", D.surface, JOINTS.surface.rises);

  // ---- drop: the dot falls onto the ledge, hits, spreads, springs back and settles ----
  const hit = 572;
  const fall = (2 * 110) / (hit / 1000);
  const drop = [
    track("ledge-drop-y", "translate", D.drop, [[0, [0, -110]], [hit, [0, 0], "hit"], [676, [0, 0]], [884, [0, -8]], [1040, [0, 0]]]),
    // The top keeps the fall's speed as the dot squashes, so the hit is at its foot alone.
    track("ledge-drop-h", "scale", D.drop, [[hit, [1, 1], [0, -fall / 45]], [640, [1, 0.76]], [884, [1, 1.04]], [1040, [1, 0.94]], [1196, [1, 1]]]),
    track("ledge-drop-w", "scale", D.drop, [[hit, [1, 1], [fall / 45, 0]], [640, [1.24, 1]], [884, [0.96, 1]], [1040, [1.06, 1]], [1196, [1, 1]]]),
    track("ledge-drop-in", "opacity", D.drop, [[0, 0], [280, 1]]),
    track("ledge-drop-neck", "scale", D.drop, [[520, [0, 0]], [624, [1.15, 0.95]], [884, [0.5, 0.42]], [1144, [0, 0]]]),
    track("ledge-drop-l-at", "translate", D.drop, [[hit, [0, 0], [-111, 0]], [1560, [-55, 0]]]),
    track("ledge-drop-l", "scale", D.drop, [[hit, [0, 0]], [676, [0.8, 0.7]], [1560, [0, 0]]]),
    track("ledge-drop-r-at", "translate", D.drop, [[hit, [0, 0], [62, 0]], [1352, [24, 0]]]),
    track("ledge-drop-r", "scale", D.drop, [[hit, [0, 0]], [676, [0.8, 0.7]], [1352, [0, 0]]]),
    // Two drips thrown up by the hit, each in an arc: up and out, a moment at the top, down into the ledge.
    track("ledge-drip-l-at", "translate", D.drop, [[hit, [0, 0], [-60, -132]], [936, [-20, -24]], [1300, [-32, 6]], [1404, [-35.2, 14]]]),
    track("ledge-drip-l", "scale", D.drop, [[hit, 0], [624, 1], [936, 0.9], [1300, 0.6], [1404, 0]]),
    track("ledge-drip-r-at", "translate", D.drop, [[hit, [0, 0], [64, -115]], [884, [14, -18]], [1196, [22, 6]], [1300, [24, 12]]]),
    track("ledge-drip-r", "scale", D.drop, [[hit, 0], [624, 0.8], [884, 0.7], [1196, 0.5], [1300, 0]]),
  ];

  // ---- buoy: the dot's own bobbing is base.css's (it turns, so it is one transform); its water is here ----
  const B = D.buoy;
  const buoy = [
    track("ledge-buoy-neck-at", "translate", B, [[1293, [-16, 0]], [1448, [-17, 0]], [1810, [-15, 0]], [2147, [-16, 0]]]),
    track("ledge-buoy-neck", "scale", B, [[310, [0, 0]], [388, [0.9, 0.514]], [491, [1.05, 0.6]], [724, [0.75, 0.5]], [983, [0.9, 0.54]], [1293, [0.5, 0.64]], [1448, [0.32, 0.68]], [1810, [1.05, 0.62]], [2147, [0.72, 0.52]], [2457, [0.95, 0.56]], [2741, [0.82, 0.483]], [3000, [0, 0]]]),
    ...[[362, 440, 750, 1060, [-28, -38, -46], [0.7, 0.55], "1"], [1733, 1836, 2172, 2534, [-28, -39, -48], [0.85, 0.6], "2"]].flatMap(([t0, t1, t2, t3, xs, [s1, s2], n]) =>
      [-1, 1].flatMap((side) => {
        const x = (v) => -16 + side * (v + 16) * -1;
        const name = `ledge-buoy-${side < 0 ? "l" : "r"}${n}`;
        return [
          track(`${name}-at`, "translate", B, [[t0, [-16, n === "1" ? -5.8 : -5.9]], [t1, [x(xs[0]), -6.5]], [t2, [x(xs[1]), -7]], [t3, [x(xs[2]), -7.5]]]),
          track(name, "scale", B, [[t0, 0], [t1, [s1, n === "1" ? s1 : 0.72]], [t2, [s2, n === "1" ? s2 : 0.5]], [t3, 0]]),
        ];
      })),
  ];

  // ---- rise: out of the Buoy, the ring fills and the dot comes back up to its place ----
  const rise = [
    track("ledge-rise-hole", "scale", D.rise, [[0, 1], [260, 0]]),
    track("ledge-rise-x", "translate", D.rise, [[160, [-16, 0]], [560, [0, 0]]]),
    track("ledge-rise-y", "translate", D.rise, [[120, [0, 10.5]], [520, [0, 0]]]),
  ];
  return { dives: dive, surface, drop, buoy, rise };
}

/** base.css's keyframes, one rule a line. */
export function ledgeCss() {
  return Object.values(moves()).flat().map((tr) => keyframes(tr)).join("\n");
}

/** The dive for site/mark.css, as lq-* (the brand page has no base.css). */
export function lqCss() {
  return moves().dives.map((tr) => keyframes(tr, tr.name.replace(/^ledge-dive-/, "lq-"))).join("\n");
}

if (import.meta.main) {
  console.log("/* base.css */");
  console.log(ledgeCss());
  console.log("\n/* site/mark.css */");
  console.log(lqCss());
}

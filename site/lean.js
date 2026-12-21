// The landing page notices the pointer (D0092): the mark's dot leans toward it like a buoy on a line, the
// ledge swells up to the dot as it comes near, and the rings drift a little against it. Nothing follows the
// pointer, and everything comes to rest. Only for a mouse, and never under reduced motion.

/** The feel. Lengths are the mark's own units (a 120 box), but DRIFT, in pixels. */
export const FEEL = {
  /** The most the dot leans, and how many marks away it still notices. */
  LEAN: 6,
  REACH: 6,
  /** How far up the ledge swells, and how near, in marks, the pointer must come. */
  SWELL: 7.5,
  NEAR: 2.2,
  /** The swell sinks back over this long once the pointer is still, in milliseconds. */
  SINK: 700,
  /** How far the rings go, across and down. */
  DRIFT: [14, 8],
  /** Springs: pull (per second squared) and damping (1 settles without passing; under it, one overshoot). */
  DOT: [110, 0.45],
  LEDGE: [140, 0.6],
  RINGS: [5, 1],
};

/** A spring's next [place, speed], `dt` milliseconds on. */
export function spring([x, v], to, dt, [pull, damping]) {
  const parts = Math.max(1, Math.ceil(dt / 8));
  const h = dt / parts / 1000;
  for (let i = 0; i < parts; i++) {
    v += (pull * (to - x) - 2 * damping * Math.sqrt(pull) * v) * h;
    x += v * h;
  }
  return Math.abs(to - x) < 0.01 && Math.abs(v) < 0.05 ? [to, 0] : [x, v];
}

/** Where the dot leans and how much the ledge swells, for a pointer `dx`, `dy` marks from the dot. */
export function notice(dx, dy) {
  const far = Math.hypot(dx, dy);
  const t = Math.min(1, far / FEEL.REACH);
  // Nothing right on it, most a third of the way out, nothing again at the edge of its reach.
  const much = far ? (FEEL.LEAN * 6.75 * t * (1 - t) ** 2) / far : 0;
  const near = Math.max(0, 1 - far / FEEL.NEAR);
  return { x: dx * much, y: dy * much, swell: FEEL.SWELL * Math.min(1, near * 2) };
}

/** Start noticing. `diving()` says whether the mark is mid-dive: it has the dot to itself then. */
export function lean(mark, art, diving) {
  const dot = mark.querySelector(".dt");
  const ledge = mark.querySelector(".nk");
  const able = matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)");
  // An upright window shows the whole width of its picture: no spare to drift into.
  const wide = matchMedia("(min-aspect-ratio: 1/1)");
  const still = () => [0, 0];
  let [x, y, up, rx, ry] = [still(), still(), still(), still(), still()];
  /** @type {{ x: number, y: number } | null} */
  let at = null;
  let stir = 0;
  let frame = 0;
  let then = 0;

  function tick(now) {
    const dt = Math.min(50, now - then);
    then = now;
    const busy = diving();
    let to = { x: 0, y: 0 };
    if (at && !busy) {
      const box = mark.getBoundingClientRect();
      to = notice((at.x - box.left) / box.width - 82.5 / 120, (at.y - box.top) / box.height - 50 / 120);
    }
    stir = busy ? 0 : stir * Math.exp(-dt / FEEL.SINK);
    if (stir < 0.05) stir = 0;
    x = spring(x, to.x, dt, FEEL.DOT);
    y = spring(y, to.y, dt, FEEL.DOT);
    up = spring(up, stir, dt, FEEL.LEDGE);
    // Against the pointer, and only leftwards: the picture's left edge is the window's.
    const drift = at && wide.matches ? [(-FEEL.DRIFT[0] * at.x) / innerWidth, FEEL.DRIFT[1] * (0.5 - at.y / innerHeight)] : [0, 0];
    rx = spring(rx, drift[0], dt, FEEL.RINGS);
    ry = spring(ry, drift[1], dt, FEEL.RINGS);
    // The dive moves the dot by its translate and scale; the lean is its transform, which the dive leaves free.
    dot.style.transform = `translate(${x[0]}px, ${y[0]}px)`;
    ledge.style.translate = `0 ${-Math.max(0, up[0])}px`;
    art.style.translate = `${Math.min(0, rx[0])}px ${ry[0]}px`;
    const moving = busy || stir || [[x, to.x], [y, to.y], [up, 0], [rx, drift[0]], [ry, drift[1]]].some(([s, goal]) => s[0] !== goal || s[1]);
    frame = moving ? requestAnimationFrame(tick) : 0;
  }
  function wake() {
    if (frame) return;
    then = performance.now();
    frame = requestAnimationFrame(tick);
  }

  addEventListener("pointermove", (e) => {
    if (!able.matches || e.pointerType !== "mouse") return;
    at = { x: e.clientX, y: e.clientY };
    const box = mark.getBoundingClientRect();
    stir = Math.max(stir, notice((at.x - box.left) / box.width - 82.5 / 120, (at.y - box.top) / box.height - 50 / 120).swell);
    wake();
  });
  document.documentElement.addEventListener("pointerleave", () => {
    at = null;
    wake();
  });
  able.addEventListener("change", () => {
    at = null;
    wake();
  });
  // For a dive that starts while the pointer rests: the dot goes back upright for it, and leans again after.
  return wake;
}

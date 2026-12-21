// The living mark (D0093, docs/design.md "Motion"): the Ledge as a liquid. Its dot falls, melts into
// the ledge, surfaces and comes to rest. One SVG plays five moves, chosen by data-move; the shapes are
// here, the movement is in base.css (.ledge), drawn from the brand deck's slide 8 and made by ledge-motion.js.
//
//   dives    working: in a slow cycle, more than two fifths of it rest
//   drop     a task is handed over: the dot falls and settles, once
//   buoy     it needs you: up from under the line as a ring, bobs twice, stays a ring, once
//   surface  a result comes up, once
//   calm     still (the default)
//
// A move never cuts another short: a new one waits until the dot is at rest (or, for surface, under the
// ledge, where a dive's own surfacing is the surface's), and leaving the Buoy the ring fills and the dot
// rises back to its place first (rise). So the dot is never somewhere one frame and elsewhere the next.
//
// The liquid edge is an SVG filter (and the ring a mask) with an id of its own in each mark, so two
// marks, or one taken off the page, never share or lose one; there is no style attribute, so a strict
// content policy lets it be. The filter is on only while a mark moves or is a buoy, and its edge is as
// sharp as one device pixel at the size the mark is drawn: sharper, and a moving edge stair-steps; softer,
// and it blurs. The parts keep their own colours inside it (a sand ring over the ink ledge). Off screen,
// or under :root[data-still], it holds where it is. Under reduced motion each move is its resting picture.

export const MOVES = ["dives", "drop", "buoy", "surface", "calm"];

/** When a move may give way, in ms into it: ledge-motion.js's JOINTS (test/web/ledge-motion.test.ts keeps them the same). */
export const DIVE = { length: 5200, leaves: 260, under: [1250, 1821], rests: 2890 };
export const SURFACE_RISES = 105;
/** The keyframes each move's dot plays, by their names' start. */
const PLAYS = { drop: "ledge-drop", buoy: "ledge-buoy", surface: "ledge-surface", rise: "ledge-rise" };

let count = 0;

/** The mark's shapes in a 120 by 120 box: the ledge, the dot, and the water between them, unseen at rest. */
const shapes = (id) => `
<defs>
  <filter id="${id}-goo" filterUnits="userSpaceOnUse" x="-60" y="-120" width="240" height="280" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="4" result="blur"/><feColorMatrix in="blur" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 30 -14" result="edge"/><feComposite in="SourceGraphic" in2="edge" operator="atop"/></filter>
  <mask id="${id}-ring" maskUnits="userSpaceOnUse" x="-60" y="-120" width="240" height="280"><rect x="-60" y="-120" width="240" height="280" fill="white"/><circle class="ledge-hole" cx="82.5" cy="50" r="16.5" fill="black"/></mask>
</defs>
<g class="ledge-ring"><g class="ledge-water">
  <rect class="ledge-bar" x="10" y="82.5" width="100" height="20" rx="10"/>
  <ellipse class="ledge-z ledge-swell" cx="83" cy="93" rx="21" ry="13"/>
  <ellipse class="ledge-z ledge-l1" cx="82.5" cy="92.5" rx="13" ry="12"/>
  <ellipse class="ledge-z ledge-r1" cx="82.5" cy="92.5" rx="13" ry="12"/>
  <ellipse class="ledge-z ledge-l2" cx="82.5" cy="92.5" rx="13" ry="12"/>
  <ellipse class="ledge-z ledge-r2" cx="82.5" cy="92.5" rx="13" ry="12"/>
  <circle class="ledge-z ledge-bead" cx="82.5" cy="66" r="4"/>
  <circle class="ledge-z ledge-drip-l" cx="62.5" cy="86.5" r="6.5"/>
  <circle class="ledge-z ledge-drip-r" cx="106.5" cy="86.5" r="6.5"/>
  <circle class="ledge-z ledge-neck" cx="82.5" cy="82.5" r="15"/>
  <g class="ledge-fly"><circle class="ledge-dot" cx="82.5" cy="50" r="22.5"/></g>
</g></g>`;

/** Marks off the screen hold still: one observer for all of a window's. */
const observers = new WeakMap();
function watch(el) {
  const view = el.ownerDocument.defaultView;
  if (!view?.IntersectionObserver) return;
  if (!observers.has(view)) observers.set(view, new view.IntersectionObserver((entries) => {
    for (const e of entries) {
      e.target.toggleAttribute("data-paused", !e.isIntersecting);
      if (e.isIntersecting) snap(e.target);
      else handOver(e.target);
    }
  }));
  observers.get(view).observe(el);
}

/**
 * The liquid edge's steepness for a mark `size` device pixels wide: the blurred edge (stdDeviation 4 of
 * 120) is cut to about one device pixel, and never steeper than the drawing's own 30. Where the cut falls
 * (0.483) stays put, so the shapes are the same size at every steepness.
 */
export function edge(size) {
  const slope = Math.min(30, Math.max(2, size * 0.0836));
  return "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 " + slope.toFixed(2) + " " + (0.5 - 0.483 * slope).toFixed(3);
}

/** Sets the edge for the size the mark is drawn at; until it is laid out, on the next frame. */
function sharpen(el, tries = 3) {
  const view = el.ownerDocument.defaultView;
  const width = el.getBoundingClientRect().width * (view?.devicePixelRatio ?? 1);
  if (width > 0) el.querySelector("feColorMatrix")?.setAttribute("values", edge(width));
  else if (tries > 0) view?.requestAnimationFrame(() => sharpen(el, tries - 1));
}

/**
 * Sets the ledge's top on a whole device pixel: the drawing is moved by under half of one, through its
 * viewBox, so the bar's long edges are sharp lines and not a row of half-lit pixels (at 18px on a 2x
 * screen its 20 units are 6 pixels, so both edges are). Measured once it is laid out, again once what
 * brought it in has settled, and whenever it comes into view.
 */
function snap(el) {
  const view = el.ownerDocument.defaultView;
  const box = el.getBoundingClientRect();
  if (!view || !box.height || !el.viewBox) return;
  const dpr = view.devicePixelRatio || 1;
  const now = el.viewBox.baseVal.y;
  // The browser draws the mark from the device pixel its box starts on.
  const top = Math.round(box.top * dpr) + ((82.5 - now) * box.height * dpr) / 120;
  const off = top - Math.round(top);
  const next = Math.round((now + (off * 120) / (box.height * dpr)) * 1000) / 1000;
  if (Math.abs(next - now) > 0.001) el.setAttribute("viewBox", "0 " + next + " 120 120");
}
function snapSoon(el) {
  const view = el.ownerDocument.defaultView;
  if (!view) return;
  view.requestAnimationFrame(() => view.requestAnimationFrame(() => snap(el)));
  view.setTimeout(() => snap(el), 400);
}

/** Puts the liquid edge on, or takes it off a mark at rest. */
function wet(el, on) {
  const water = el.querySelector(".ledge-water");
  const ring = el.querySelector(".ledge-ring");
  if (on) {
    water.setAttribute("filter", `url(#${el.dataset.id}-goo)`);
    sharpen(el);
  } else water.removeAttribute("filter");
  if (on && ["buoy", "rise"].includes(el.dataset.move)) ring.setAttribute("mask", `url(#${el.dataset.id}-ring)`);
  else ring.removeAttribute("mask");
}

/** The move each mark waits to make. */
const waiting = new WeakMap();

/** How far into its move the mark is, in ms (within a dive's cycle), or null when nothing runs. */
function moment(el) {
  if (el.hasAttribute("data-rest")) return null;
  const run = el.querySelector(".ledge-dot")?.getAnimations?.()[0];
  if (!run || run.currentTime === null) return null;
  const t = Number(run.currentTime);
  return el.dataset.move === "dives" ? t % DIVE.length : t;
}

/** Plays `move` now, from `at` ms into it. */
function start(el, move, at = 0) {
  el.removeAttribute("data-rest");
  el.dataset.move = move;
  wet(el, move !== "calm");
  const runs = el.getAnimations?.({ subtree: true }) ?? [];
  if (at) for (const run of runs) run.currentTime = at;
  // Under reduced motion nothing runs: the rise is over as soon as it starts.
  if (move === "rise" && !runs.length) settled(el);
}

/** A move made once has ended: the mark rests, or goes on to what waits. */
function settled(el) {
  if (el.dataset.move === "rise") {
    const next = waiting.get(el) ?? "calm";
    waiting.delete(el);
    start(el, next);
    return;
  }
  el.setAttribute("data-rest", "");
  if (el.dataset.move !== "buoy") wet(el, false);
  snap(el);
  handOver(el);
}

/** Makes the move that waits as soon as the one under way lets it: now, or at its next rest. */
function handOver(el) {
  if (!waiting.has(el)) return;
  const next = waiting.get(el);
  const from = el.dataset.move;
  if (from === next) return void waiting.delete(el);
  const go = (move, at = 0) => {
    waiting.delete(el);
    start(el, move, at);
  };
  // Unseen (off the screen, or in a page not shown), nothing is waited for: its animations hold still.
  if (el.hasAttribute("data-paused") || el.ownerDocument.documentElement?.hasAttribute("data-still")) return go(next);
  const t = moment(el);
  if (t === null) {
    // At rest. The ring fills and rises first; else the next move starts from the same resting picture.
    if (from === "buoy" && el.hasAttribute("data-rest")) return start(el, "rise");
    return go(next);
  }
  // Any other move made once is waited out: settled() hands over when it ends.
  if (from !== "dives") return;
  const resting = t >= DIVE.rests || t <= DIVE.leaves;
  let wait;
  if (next === "surface") {
    if (t >= DIVE.under[0] && t < DIVE.under[1]) return go("surface", Math.max(0, SURFACE_RISES - (DIVE.under[1] - t)));
    if (t >= DIVE.under[1] && t < DIVE.rests) return go("surface", t - DIVE.under[1] + SURFACE_RISES);
    // From rest, the dot goes under first: on into this dive, from the moment it would have left anyway.
    if (resting) for (const run of el.getAnimations({ subtree: true })) run.currentTime = DIVE.leaves;
    wait = DIVE.under[0] - (resting ? DIVE.leaves : t);
  } else {
    if (resting) return go(next);
    wait = DIVE.rests - t;
  }
  el.ownerDocument.defaultView?.setTimeout(() => handOver(el), Math.min(1000, Math.max(16, wait)));
}

/** A mark: an aria-hidden <svg class="ledge"> one em square, in the text's colour, playing `move`. */
export function ledge(doc, move = "calm") {
  const holder = doc.createElement("span");
  const id = `ledge-${++count}`;
  holder.innerHTML = `<svg class="ledge" viewBox="0 0 120 120" width="1em" height="1em" fill="currentColor" aria-hidden="true" focusable="false">${shapes(id)}</svg>`;
  const el = holder.firstElementChild;
  el.dataset.id = id;
  // A move made once is over when its dot has settled: then nothing is running and nothing is filtered.
  // Only the move under way counts: the dot's other keyframes end at the same moment, after it has gone on.
  el.addEventListener("animationend", (e) => {
    if (!e.target.classList.contains("ledge-dot") || el.hasAttribute("data-rest")) return;
    const plays = PLAYS[el.dataset.move];
    if (plays && e.animationName.startsWith(plays)) settled(el);
  });
  watch(el);
  snapSoon(el);
  setMove(el, move);
  return el;
}

/** Changes what a mark does, from its next rest. The move it already makes goes on, or stays at rest; `again` plays it from its start, now. */
export function setMove(el, move, again = false) {
  const next = MOVES.includes(move) ? move : "calm";
  if (again) {
    waiting.delete(el);
    if (el.dataset.move === next) {
      el.dataset.move = "calm";
      void el.getBoundingClientRect();
    }
    return start(el, next);
  }
  if (!el.dataset.move) return start(el, next);
  if (el.dataset.move === next && !waiting.has(el)) return;
  const pending = waiting.has(el);
  waiting.set(el, next);
  // Already waiting for a rest, or rising: that hands over in its time.
  if (!pending) handOver(el);
}

/** Holds every mark of a page where it is, or lets them go on: for a page that is laid out but not shown (the chat's frame in the closed dock). */
export function stillLedges(doc, still) {
  doc.documentElement.toggleAttribute("data-still", still);
  if (still) for (const el of doc.querySelectorAll(".ledge")) handOver(el);
}

/** Puts a living mark in each element that asks for one in the markup: <span data-ledge="dives"></span>. */
export function dressLedges(root) {
  const doc = root.ownerDocument ?? root;
  for (const slot of root.querySelectorAll("[data-ledge]")) if (!slot.firstElementChild) slot.append(ledge(doc, slot.dataset.ledge));
}

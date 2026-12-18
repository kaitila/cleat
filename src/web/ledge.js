// The living mark (D0093, docs/design.md "Motion"): the Ledge as a liquid. Its dot falls, melts into
// the ledge, surfaces and comes to rest. One SVG plays five moves, chosen by data-move; the shapes are
// here, the movement is in base.css (.ledge), drawn from the brand deck's slide 8.
//
//   dives    working: in a slow cycle, more than two fifths of it rest
//   drop     a task is handed over: the dot falls and settles, once
//   buoy     it needs you: up from under the line as a ring, bobs twice, stays a ring, once
//   surface  a result comes up, once
//   calm     still (the default)
//
// The liquid edge is an SVG filter (and the ring a mask) with an id of its own in each mark, so two
// marks, or one taken off the page, never share or lose one; there is no style attribute, so a strict
// content policy lets it be. The filter is on only while a mark moves or is a buoy. Off screen, or
// under :root[data-still], it holds where it is. Under reduced motion each move is its resting picture.

export const MOVES = ["dives", "drop", "buoy", "surface", "calm"];

let count = 0;

/** The mark's shapes in a 120 by 120 box: the ledge, the dot, and the water between them, unseen at rest. */
const shapes = (id) => `
<defs>
  <filter id="${id}-goo" filterUnits="userSpaceOnUse" x="-60" y="-120" width="240" height="280" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="4"/><feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 30 -14"/></filter>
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
  <circle class="ledge-dot" cx="82.5" cy="50" r="22.5"/>
</g></g>`;

/** Marks off the screen hold still: one observer for all of a window's. */
const observers = new WeakMap();
function watch(el) {
  const view = el.ownerDocument.defaultView;
  if (!view?.IntersectionObserver) return;
  if (!observers.has(view)) observers.set(view, new view.IntersectionObserver((entries) => {
    for (const e of entries) e.target.toggleAttribute("data-paused", !e.isIntersecting);
  }));
  observers.get(view).observe(el);
}

/** Puts the liquid edge on, or takes it off a mark at rest. */
function wet(el, on) {
  const water = el.querySelector(".ledge-water");
  const ring = el.querySelector(".ledge-ring");
  if (on) water.setAttribute("filter", `url(#${el.dataset.id}-goo)`);
  else water.removeAttribute("filter");
  if (on && el.dataset.move === "buoy") ring.setAttribute("mask", `url(#${el.dataset.id}-ring)`);
  else ring.removeAttribute("mask");
}

/** A mark: an aria-hidden <svg class="ledge"> one em square, in the text's colour, playing `move`. */
export function ledge(doc, move = "calm") {
  const holder = doc.createElement("span");
  const id = `ledge-${++count}`;
  holder.innerHTML = `<svg class="ledge" viewBox="0 0 120 120" width="1em" height="1em" fill="currentColor" aria-hidden="true" focusable="false">${shapes(id)}</svg>`;
  const el = holder.firstElementChild;
  el.dataset.id = id;
  // A move made once is over when its dot has settled: then nothing is running and nothing is filtered.
  el.addEventListener("animationend", (e) => {
    if (!e.target.classList.contains("ledge-dot") || el.dataset.move === "dives") return;
    el.setAttribute("data-rest", "");
    if (el.dataset.move !== "buoy") wet(el, false);
  });
  watch(el);
  setMove(el, move);
  return el;
}

/** Changes what a mark does. The move it already makes goes on, or stays at rest; `again` plays it from its start. */
export function setMove(el, move, again = false) {
  const next = MOVES.includes(move) ? move : "calm";
  if (el.dataset.move === next && !again) return;
  el.removeAttribute("data-rest");
  if (again && el.dataset.move === next) {
    el.dataset.move = "calm";
    void el.getBoundingClientRect();
  }
  el.dataset.move = next;
  wet(el, next !== "calm");
}

/** Holds every mark of a page where it is, or lets them go on: for a page that is laid out but not shown (the chat's frame in the closed dock). */
export function stillLedges(doc, still) {
  doc.documentElement.toggleAttribute("data-still", still);
}

/** Puts a living mark in each element that asks for one in the markup: <span data-ledge="dives"></span>. */
export function dressLedges(root) {
  const doc = root.ownerDocument ?? root;
  for (const slot of root.querySelectorAll("[data-ledge]")) if (!slot.firstElementChild) slot.append(ledge(doc, slot.dataset.ledge));
}

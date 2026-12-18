// The brand page (D0092): the wheel and the keys move a heavy page that always lands on a whole slide
// (glide.js has the motion and its numbers), by moving the real scroll position, so the scrollbar, links,
// find and Tab work as on any page. A phone, a touch screen and reduced motion keep the browser's own
// scrolling. Only what is on screen plays. fit.js has set the scale.
import { aim, pixels, rest, step, still, wheel } from "./glide.js";

const root = document.documentElement;
const phone = matchMedia("(max-width: 600px), (max-width: 900px) and (orientation: portrait)");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const touch = matchMedia("(hover: none), (pointer: coarse)");
const pages = /** @type {HTMLElement[]} */ ([...document.querySelectorAll(".page")]);
const rail = /** @type {HTMLElement} */ (document.querySelector(".rail"));
const links = [...rail.querySelectorAll("li a")];
const last = pages.length - 1;
/** The browser scrolls, not us. */
const native = () => phone.matches || calm.matches || touch.matches;

const top = (i) => pages[i].getBoundingClientRect().top + scrollY;
/** A slide's height: all are the same but on a phone. */
let high = 1;
const measure = () => (high = Math.max(1, (top(last) - top(0)) / last));
measure();

/** The slide nearest the middle of the window. */
function nearest() {
  let at = 0;
  for (const [i, p] of pages.entries()) if (p.getBoundingClientRect().top <= innerHeight / 2) at = i;
  return at;
}

// ---------- the glide ----------
let body = rest(pages.length, nearest());
let frame = 0;
let then = 0;
/** Where we last put the page: anywhere else, someone else moved it. */
let put = scrollY;
const ours = () => Math.abs(scrollY - put) < 2;

function tick(now) {
  frame = 0;
  // The scrollbar, find or a link took the page mid-glide: let it, and settle from there (below).
  if (!ours()) return void (body = rest(pages.length, nearest()));
  body = step(body, Math.min(64, now - then), now);
  then = now;
  scrollTo({ top: body.x * high, behavior: "instant" });
  put = scrollY;
  if (still(body)) named(body.goal);
  else frame = requestAnimationFrame(tick);
  show();
}
function go() {
  if (frame) return;
  then = performance.now();
  put = scrollY;
  frame = requestAnimationFrame(tick);
}
/** The address names the slide it rests on, without filling the history. */
const named = (i) => history.replaceState(null, "", i ? `#${pages[i].id}` : location.pathname + location.search);

/** To slide `i`, from wherever the page is. */
function to(i) {
  const goal = Math.min(last, Math.max(0, i));
  if (native()) {
    scrollTo({ top: top(goal), behavior: calm.matches ? "instant" : "smooth" });
    return named(goal);
  }
  if (!frame) body = { ...body, x: scrollY / high, hook: scrollY / high, v: 0 };
  body = aim(body, goal);
  go();
}

addEventListener(
  "wheel",
  (e) => {
    // Zooming, a pinched-in page, sideways and a wheel with a key held are the browser's.
    if (native() || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || (visualViewport?.scale ?? 1) > 1.01 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    if (!frame) body = { ...body, x: scrollY / high, hook: scrollY / high };
    body = wheel(body, { dy: pixels(e.deltaY, e.deltaMode, high), at: e.timeStamp, page: high });
    if (!still(body)) go();
  },
  { passive: false },
);

addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  const by = e.key === " " ? (e.shiftKey ? -1 : 1) : e.shiftKey ? 0 : { ArrowDown: 1, ArrowRight: 1, PageDown: 1, ArrowUp: -1, ArrowLeft: -1, PageUp: -1, Home: -Infinity, End: Infinity }[e.key];
  // On a phone and the like, only sideways steps: slides are taller than the screen there.
  if (!by || (native() && !calm.matches && !e.key.startsWith("Arrow")) || (phone.matches && !/Left|Right/.test(e.key))) return;
  e.preventDefault();
  const from = native() ? nearest() : body.goal;
  // Held down, it waits for the page to keep up.
  if (e.repeat && Math.abs(scrollY / high - from) > 0.5) return;
  to(from + by);
});

for (const [i, a] of links.entries()) a.addEventListener("click", (e) => (e.preventDefault(), to(i)));
// Tab into a slide that is elsewhere: the whole of it comes.
for (const [i, p] of pages.entries()) p.addEventListener("focusin", () => !native() && i !== body.goal && to(i));

// ---------- moved by something else: the scrollbar, find, a link, a finger ----------
let fingers = 0;
let quiet = 0;
for (const name of ["touchstart", "touchend", "touchcancel"]) addEventListener(name, (e) => (fingers = /** @type {TouchEvent} */ (e).touches.length), { passive: true });
function settle() {
  if (frame || fingers || native() || ours()) return;
  to(nearest());
}
addEventListener(
  "scroll",
  () => {
    show();
    if (frame || "onscrollend" in window) return;
    clearTimeout(quiet);
    quiet = setTimeout(settle, 250);
  },
  { passive: true },
);
addEventListener("scrollend", settle);

// ---------- the size ----------
// Another size: the same slide, whole, at once. (On a phone the browser's bars come and go: only a new width counts.)
let size = [root.clientWidth, innerHeight];
function resized() {
  const now = [root.clientWidth, innerHeight];
  if (now[0] === size[0] && (phone.matches || now[1] === size[1])) return;
  const at = frame ? body.goal : where;
  size = now;
  fit();
  measure();
  cancelAnimationFrame(frame);
  frame = 0;
  body = rest(pages.length, at);
  if (at || scrollY) scrollTo({ top: top(at), behavior: "instant" });
  put = scrollY;
  show();
}
addEventListener("resize", resized);
new ResizeObserver(resized).observe(root);

// ---------- what plays, and the rail ----------
let where = 0;
/** A slide starts as it lands (on a phone, once a third of it or of the window shows) and holds still once gone. */
function show() {
  const nears = native() ? 0.33 : 0.88;
  for (const [i, p] of pages.entries()) {
    const box = p.getBoundingClientRect();
    const seen = Math.min(innerHeight, box.bottom) - Math.max(0, box.top);
    if (seen <= 0.5) p.classList.add("off");
    else if (seen / Math.min(innerHeight, box.height) >= nears && (!frame || i === body.goal)) p.classList.remove("off");
  }
  where = nearest();
  rail.style.setProperty("--depth", String(Math.min(1, Math.max(0, scrollY / (high * last)))));
  for (const [i, a] of links.entries()) i === where ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current");
}
for (const p of pages) p.classList.add("off");
show();
// Opened or come back to between two slides.
addEventListener("load", () => (put = scrollY + 9, settle()));

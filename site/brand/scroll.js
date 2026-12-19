// Scrolling with weight (D0092, D0102, D0112), for the brand page and the landing page: the wheel, the keys
// and a finger move a heavy page that always lands on a whole one of `pages` (glide.js has the motion), by
// moving the real scroll position, so the scrollbar, links, find and Tab work as on any page. Where
// `native()` says so (reduced motion, a window too small for a page) the browser scrolls by itself.
// No CSS scroll snapping anywhere: a page that snaps makes iOS brake every flick hard.
import { aim, along, FEEL, hold, on, pixels, release, rest, step, still, wheel } from "./glide.js";

/** A finger has to go this many pixels before it has the page: less is a tap. */
const SLOP = 6;
/** Held still this long first, it is selecting text: the browser's. */
const PRESS = 450;
/** A finger's speed is what it did in its last this many milliseconds; still for STILL of them, it has none. */
const RECENT = 100;
const STILL = 90;

/**
 * @param {object} o
 * @param {HTMLElement[]} o.pages one after another; one taller than the window is read to its end before the next
 * @param {Element[]} o.links the rail's, one per page
 * @param {() => boolean} o.native the browser scrolls, not us
 * @param {() => boolean} o.phone its bars come and go: there only a new width is a new size
 * @param {{ matches: boolean }} o.calm reduced motion
 * @param {typeof FEEL} [o.feel]
 * @param {() => void} [o.fit] the window has a new size: before anything is measured
 * @param {(now: { at: number, where: number, goal: number, moving: boolean, slip: number }) => void} o.show
 *   the page is at `at` (in pages, with a fraction), nearest `where`, and `slip` pixels further than a scroll position can say
 */
export function heavy({ pages, links, native, phone, calm, feel = FEEL, fit = () => {}, show: draw }) {
  const root = document.documentElement;
  const last = pages.length - 1;
  const top = (i) => pages[i].getBoundingClientRect().top + scrollY;
  /** A page's height (their average, where a phone makes some taller), and where each may rest (glide.js). */
  let high = 1;
  let stops = pages.map((_, i) => [i, i]);
  /** Some page is taller than the window: then the wheel and the up and down keys are the browser's. */
  let tall = false;
  function measure() {
    high = Math.max(1, (top(last) - top(0)) / last);
    const most = root.scrollHeight - innerHeight;
    const place = (y) => Math.round(((y > most + 1 ? most : y) / high) * 1e6) / 1e6;
    stops = pages.map((p, i) => [place(top(i)), place(Math.max(top(i), top(i) + p.offsetHeight - innerHeight))]);
    tall = stops.some(([from, to]) => (to - from) * high > 1);
  }
  measure();

  /** The page nearest the middle of the window. */
  function nearest() {
    let at = 0;
    for (const [i, p] of pages.entries()) if (p.getBoundingClientRect().top <= innerHeight / 2) at = i;
    return at;
  }

  /** Where the page is, in pages with a fraction, whatever their heights: one taller than the window counts once its end is in. */
  function place() {
    for (let i = 0; i < last; i++) {
      const box = pages[i].getBoundingClientRect();
      const view = Math.min(innerHeight, box.height);
      if (box.bottom > 0.5) return i + Math.min(1, Math.max(0, 1 - box.bottom / view));
    }
    return last;
  }

  // ---------- the glide ----------
  /** At rest where the page is now. */
  const here = () => hold(rest(pages.length), scrollY / high);
  /** At rest on page `i`. */
  const onPage = (i) => hold(rest(pages.length), stops[i][0]);
  let body = onPage(nearest());
  let frame = 0;
  let then = 0;
  let where = 0;
  /** Where we last put the page: anywhere else, someone else moved it. */
  let put = scrollY;
  const ours = () => Math.abs(scrollY - put) < 2;
  /** The finger that has the page, once it has gone SLOP; see below. */
  let finger = null;
  const moving = () => !!frame || !!finger?.has;
  /** The page it is on its way to, or rests on. */
  const goal = () => on(body.goal, stops);

  function show() {
    where = nearest();
    // Mid-glide the body's own place: the scroll position is rounded to a pixel.
    const at = moving() || (still(body) && ours() && !native()) ? along(body.x, stops) : place();
    // What that rounding left out, so that what stands still and what scrolls don't shiver against each other.
    draw({ at, where, goal: goal(), moving: !!frame, slip: moving() ? scrollY - body.x * high : 0 });
    for (const [i, a] of links.entries()) i === where ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current");
  }
  /** Puts the page where the body is. */
  function move() {
    scrollTo({ top: body.x * high, behavior: "instant" });
    put = scrollY;
  }
  function tick(now) {
    frame = 0;
    // The scrollbar, find or a link took the page mid-glide: let it, and settle from there (below).
    if (!ours()) return void (body = here());
    body = step(body, Math.min(64, now - then), now, feel);
    then = now;
    move();
    if (still(body)) named(goal());
    else frame = requestAnimationFrame(tick);
    show();
  }
  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function go() {
    if (frame) return;
    then = performance.now();
    put = scrollY;
    frame = requestAnimationFrame(tick);
  }
  /** The address names the page it rests on, without filling the history. */
  const named = (i) => history.replaceState(null, "", i ? `#${pages[i].id}` : location.pathname + location.search);

  /** To page `i`, from wherever this is. */
  function to(i) {
    const next = Math.min(last, Math.max(0, i));
    if (native()) {
      scrollTo({ top: top(next), behavior: calm.matches ? "instant" : "smooth" });
      return named(next);
    }
    if (!frame) measure(), (body = { ...body, x: scrollY / high, hook: scrollY / high, v: 0 });
    body = aim(body, stops[next][0]);
    go();
  }
  /** Zoomed in with two fingers: moving about in that is the browser's. */
  const pinched = () => (visualViewport?.scale ?? 1) > 1.01;

  addEventListener(
    "wheel",
    (e) => {
      // Zooming, a pinched-in page, sideways and a wheel with a key held are the browser's.
      if (native() || tall || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || pinched() || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      if (!frame) body = { ...body, x: scrollY / high, hook: scrollY / high };
      body = wheel(body, { dy: pixels(e.deltaY, e.deltaMode, high, feel), at: e.timeStamp, page: high }, feel);
      if (!still(body)) go();
    },
    { passive: false },
  );

  addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    // Space presses the button it is on.
    if (e.key === " " && e.target instanceof Element && e.target.closest("button")) return;
    const by = e.key === " " ? (e.shiftKey ? -1 : 1) : e.shiftKey ? 0 : { ArrowDown: 1, ArrowRight: 1, PageDown: 1, ArrowUp: -1, ArrowLeft: -1, PageUp: -1, Home: -Infinity, End: Infinity }[e.key];
    // On a phone and the like, only sideways steps: pages are taller than the screen there.
    if (!by || (native() && !calm.matches && !e.key.startsWith("Arrow")) || ((phone() || (tall && !native())) && !/Left|Right/.test(e.key))) return;
    e.preventDefault();
    const from = native() ? nearest() : goal();
    // Held down, it waits for the page to keep up.
    if (e.repeat && Math.abs(along(scrollY / high, stops) - from) > 0.5) return;
    to(from + by);
  });

  for (const [i, a] of links.entries()) a.addEventListener("click", (e) => (e.preventDefault(), to(i)));
  // Tab into a page that is elsewhere: the whole of it comes.
  for (const [i, p] of pages.entries()) p.addEventListener("focusin", () => !native() && i !== goal() && to(i));

  // ---------- a finger ----------
  // It has the page: the page goes where it goes, stops under it mid-glide, and on letting go carries on at
  // its speed to a whole page. Two fingers, sideways, a long press, and pulling past either end (to load the
  // page again) are the browser's, and whatever it scrolls settles like the rest (below).
  let fingers = 0;
  /** Off to where it comes to rest from a speed of `v` pages a second. */
  function letGo(v, bound) {
    body = release(body, v, stops, feel, bound);
    if (still(body)) named(goal());
    else go();
  }
  addEventListener(
    "touchstart",
    (e) => {
      fingers = e.touches.length;
      if (native()) return;
      const was = finger;
      finger = null;
      if (fingers > 1 || pinched()) return void (was && letGo(0));
      const caught = !still(body) || !ours();
      const bound = frame ? body.goal : undefined;
      stop();
      measure();
      if (caught) body = here();
      put = scrollY;
      const [t] = e.touches;
      finger = { x: t.clientX, y: t.clientY, from: scrollY, has: false, caught, bound, trail: [{ y: t.clientY, at: e.timeStamp }] };
    },
    { passive: true },
  );
  addEventListener(
    "touchmove",
    (e) => {
      if (!finger) return;
      const [t] = e.touches;
      const [dx, dy] = [t.clientX - finger.x, t.clientY - finger.y];
      if (!finger.has) {
        const far = Math.hypot(dx, dy) >= SLOP;
        const past = (dy > 2 && scrollY <= 0) || (dy < -2 && scrollY >= root.scrollHeight - innerHeight - 1);
        if (!e.cancelable || past || (far && Math.abs(dx) > Math.abs(dy)) || (!finger.caught && e.timeStamp - finger.trail[0].at > PRESS)) {
          const { caught } = finger;
          finger = null;
          if (caught) letGo(0);
          return;
        }
      }
      // From its first pixel: once the browser has begun to scroll, it doesn't give the page back.
      e.preventDefault();
      const now = { y: t.clientY, at: e.timeStamp };
      if (!finger.has) {
        if (Math.abs(dy) < SLOP) return;
        // Taken from here, so the page doesn't jump by what it waited.
        finger.has = true;
        finger.y = t.clientY;
      }
      finger.trail = [...finger.trail.filter((p) => now.at - p.at <= RECENT), now];
      body = hold(body, Math.min(stops[last][1], Math.max(0, (finger.from + finger.y - t.clientY) / high)));
      move();
      show();
    },
    { passive: false },
  );
  for (const name of ["touchend", "touchcancel"]) {
    addEventListener(
      name,
      (e) => {
        fingers = /** @type {TouchEvent} */ (e).touches.length;
        const was = finger;
        finger = null;
        // The browser had it, and may have left it between two pages and said so while the finger was still down.
        if (!was) return later(true);
        if (!was.has && !was.caught) return;
        const [first, end] = [was.trail[0], was.trail.at(-1)];
        const thrown = name === "touchend" && end && end.at > first.at && e.timeStamp - end.at < STILL;
        letGo(thrown ? ((first.y - end.y) / (end.at - first.at) / high) * 1000 : 0, was.bound);
      },
      { passive: true },
    );
  }

  // ---------- moved by something else: the scrollbar, find, a link, the browser's own scrolling ----------
  let quiet = 0;
  function settle() {
    if (frame || fingers || native() || pinched() || ours()) return;
    measure();
    body = here();
    put = scrollY;
    letGo(0);
  }
  /** Once it has been quiet for a while: where the browser doesn't say when a scroll has ended, or when `asked`. */
  function later(asked = false) {
    if (!asked && !quiet && "onscrollend" in window) return;
    clearTimeout(quiet);
    quiet = setTimeout(() => ((quiet = 0), settle()), 250);
  }
  addEventListener(
    "scroll",
    () => {
      if (!moving()) show();
      if (!frame) later();
    },
    { passive: true },
  );
  addEventListener("scrollend", settle);

  // ---------- the size ----------
  // Another size: the same page, whole, at once.
  let size = [root.clientWidth, innerHeight];
  function resized() {
    const now = [root.clientWidth, innerHeight];
    if (now[0] === size[0] && (phone() || now[1] === size[1])) return;
    const at = frame ? goal() : where;
    size = now;
    fit();
    measure();
    stop();
    finger = null;
    body = onPage(at);
    if (at || scrollY) scrollTo({ top: top(at), behavior: "instant" });
    put = scrollY;
    show();
  }
  addEventListener("resize", resized);
  new ResizeObserver(resized).observe(root);

  show();
  // Opened or come back to between two pages.
  addEventListener("load", () => ((put = scrollY + 9), settle()));
  return { to };
}

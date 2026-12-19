// Scrolling with weight (D0092, D0102), for the brand page and the landing page: the wheel and the keys move
// a heavy page that always lands on a whole one of `pages` (glide.js has the motion), by moving the real
// scroll position, so the scrollbar, links, find and Tab work as on any page. Where `native()` says so (a
// phone, a touch screen, reduced motion) the browser scrolls by itself.
import { aim, FEEL, pixels, rest, step, still, wheel } from "./glide.js";

/**
 * @param {object} o
 * @param {HTMLElement[]} o.pages one after another, all of one height but where `native()`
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
  /** A page's height: all are the same but on a phone. */
  let high = 1;
  const measure = () => (high = Math.max(1, (top(last) - top(0)) / last));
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
  let body = rest(pages.length, nearest());
  let frame = 0;
  let then = 0;
  let where = 0;
  /** Where we last put the page: anywhere else, someone else moved it. */
  let put = scrollY;
  const ours = () => Math.abs(scrollY - put) < 2;

  function show() {
    where = nearest();
    // Mid-glide the body's own place: the scroll position is rounded to a pixel.
    const at = frame || (still(body) && ours() && !native()) ? body.x : place();
    // What that rounding left out, so that what stands still and what scrolls don't shiver against each other.
    draw({ at, where, goal: body.goal, moving: !!frame, slip: frame ? scrollY - at * high : 0 });
    for (const [i, a] of links.entries()) i === where ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current");
  }
  function tick(now) {
    frame = 0;
    // The scrollbar, find or a link took the page mid-glide: let it, and settle from there (below).
    if (!ours()) return void (body = rest(pages.length, nearest()));
    body = step(body, Math.min(64, now - then), now, feel);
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
  /** The address names the page it rests on, without filling the history. */
  const named = (i) => history.replaceState(null, "", i ? `#${pages[i].id}` : location.pathname + location.search);

  /** To page `i`, from wherever this is. */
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
    if (!by || (native() && !calm.matches && !e.key.startsWith("Arrow")) || (phone() && !/Left|Right/.test(e.key))) return;
    e.preventDefault();
    const from = native() ? nearest() : body.goal;
    // Held down, it waits for the page to keep up.
    if (e.repeat && Math.abs(scrollY / high - from) > 0.5) return;
    to(from + by);
  });

  for (const [i, a] of links.entries()) a.addEventListener("click", (e) => (e.preventDefault(), to(i)));
  // Tab into a page that is elsewhere: the whole of it comes.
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
      if (!frame) show();
      if (frame || "onscrollend" in window) return;
      clearTimeout(quiet);
      quiet = setTimeout(settle, 250);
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

  show();
  // Opened or come back to between two pages.
  addEventListener("load", () => ((put = scrollY + 9), settle()));
  return { to };
}

// Two moves that keep a growing sheet calm (docs/design.md, "Motion"), for the chat view and the dock.
// - follower(): keeps a scroller at its end as what is in it grows. It glides there on a critically
//   damped spring that carries its speed from one line to the next, so a stream of lines is one
//   steady drift and not a step for each. Settled, it asks for no frame. The person's own wheel,
//   touch, key or press lets go of it at once.
// - flip(): a change of layout drawn from where things were: each element given is measured before
//   and after the change, and one that moved is shown where it was and glides to its place. The moves
//   add up (composite "add"), so a second change in mid-glide goes on from where the first one is.
// Both read their timing from base.css. Under reduced motion nothing travels: they go straight there.

/** The spring settles to within half a percent after ωt of this: (1 + ωt)·e^(−ωt) = 0.005. */
const SETTLE = 7.43;

function token(doc, name) {
  return doc.defaultView.getComputedStyle(doc.documentElement).getPropertyValue(name).trim();
}

const reducedMotion = (win) => win.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * Keeps `scroller` at its end. go(): glide there (from wherever it is, at the speed it has); jump():
 * straight there; stop(): let go where it is; moving(): true while it glides. `onStep()` after each
 * of its own moves of the scroller.
 */
export function follower(scroller, { onStep = () => {} } = {}) {
  const doc = scroller.ownerDocument;
  const win = doc.defaultView;
  let frame = 0;
  let last = 0;
  let pos = 0;
  let vel = 0;
  let omega = 0;
  /** Where it last put the scroller: anything else that moves it (the person, a script) is not its own. */
  let put = -1;
  const own = () => Math.abs(scroller.scrollTop - put) < 2;
  /** Room past the end that is about to be given back (settle()): it goes to the end there will be then. */
  let ahead = null;
  const room = () => (ahead ? Math.max(0, ahead.room()) : 0);
  /** The room is the page's to give back now: it has arrived, or it was let go of. */
  function handBack() {
    const was = ahead;
    ahead = null;
    was?.done();
  }

  /**
   * What was just sent (hold()): the element it finds is kept in sight, its top never above the
   * scroller's, so the answer coming in under it never pushes it out. Let go by the person's own
   * input, and once they are at the end themselves (the page's stop()).
   */
  let held = null;
  let heldSince = 0;
  /** How long it waits, where it is, for what was sent to be drawn: it never runs ahead and turns back. */
  const HOLD_WAIT_MS = 1500;
  function heldTop() {
    if (!held) return Infinity;
    const el = held();
    if (!el || !el.isConnected) return performance.now() - heldSince < HOLD_WAIT_MS ? scroller.scrollTop : Infinity;
    const gap = parseFloat(win.getComputedStyle(scroller).scrollPaddingTop) || 0;
    return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - gap;
  }
  const end = () => Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight - room(), heldTop()));

  function step(t) {
    // Moved by somebody else since the last frame: theirs, and it lets go.
    if (!own() && scroller.scrollTop < put) {
      frame = 0;
      last = 0;
      vel = 0;
      handBack();
      return;
    }
    const target = end();
    const dt = last ? Math.min((t - last) / 1000, 0.05) : 1 / 60;
    last = t;
    // What shrank under it took the scroller with it: from there.
    pos = Math.min(pos, Math.max(0, scroller.scrollHeight - scroller.clientHeight));
    const x = pos - target;
    const e = Math.exp(-omega * dt);
    const nx = (x + (vel + omega * x) * dt) * e;
    vel = (vel - (vel + omega * x) * omega * dt) * e;
    pos = target + nx;
    if (Math.abs(nx) < 0.5 && Math.abs(vel) < 30) {
      scroller.scrollTop = target;
      put = scroller.scrollTop;
      frame = 0;
      last = 0;
      vel = 0;
      onStep();
      // There: the room past the end can go, and nothing moves when it does.
      handBack();
      return;
    }
    scroller.scrollTop = pos;
    put = scroller.scrollTop;
    onStep();
    frame = win.requestAnimationFrame(step);
  }

  const api = {
    go() {
      if (reducedMotion(win)) return api.jump();
      if (frame) return;
      omega = SETTLE / ((parseFloat(token(doc, "--dur-follow")) || 420) / 1000);
      pos = scroller.scrollTop;
      put = pos;
      last = 0;
      frame = win.requestAnimationFrame(step);
    },
    jump() {
      api.stop();
      scroller.scrollTop = Math.min(scroller.scrollHeight, end());
      onStep();
    },
    /**
     * `find()` gives the element to keep in sight (what the person just sent), or null while it isn't
     * there yet: the end it glides to stops where that element's top meets the scroller's. hold(null) lets go.
     */
    hold(find) {
      held = find;
      heldSince = performance.now();
    },
    /**
     * `room()` px past the end are about to be given back (a turn's end: what was at work fades where
     * it was). It glides at once to the end there will be once they have gone, and then calls `done()`,
     * which gives them back: the end is already where the scroller is, so nothing jumps. Also called
     * when it is let go of on the way, and at once under reduced motion.
     */
    settle(roomNow, done) {
      handBack();
      ahead = { room: roomNow, done };
      if (reducedMotion(win)) return handBack();
      // Already there (a sheet shorter than its window, or one scrolled up): nothing to glide.
      if (scroller.scrollTop <= end() + 0.5 && !frame) return handBack();
      api.go();
    },
    stop() {
      if (frame) win.cancelAnimationFrame(frame);
      frame = 0;
      last = 0;
      vel = 0;
      handBack();
    },
    /** True while it glides and the scroller is where it put it: a scroll now is its own. */
    moving: () => frame !== 0 && own(),
  };
  for (const type of ["wheel", "touchstart", "keydown", "pointerdown"]) {
    scroller.addEventListener(type, () => {
      held = null;
      api.stop();
    }, { passive: true });
  }
  return api;
}

/**
 * For hold(): the newest element of `selector` in `root` whose words begin as `sent` does (pictures and
 * links are drawn as pills, so only the words before the first of them are compared), or null.
 */
export function sentIn(root, selector, sent) {
  const squash = (t) => String(t).replace(/\s+/g, " ").trim();
  const key = squash(String(sent).split(/\[Image #|https?:\/\//)[0]).slice(0, 40);
  if (!key) return () => null;
  return () => {
    const last = [...root.querySelectorAll(selector)].at(-1);
    return last && squash(last.textContent).startsWith(key) ? last : null;
  };
}

/**
 * Runs `change()`, then lets each of `els()` that it moved glide from where it was to where it is
 * now, on --ease-gentle over --dur-gentle. Only what is in sight moves; under reduced motion nothing does.
 */
let flipping = false;
export function flip(els, change) {
  // Inside another flip: that one measures this change with its own.
  if (flipping) return change();
  const list = els().filter((el) => el && el.isConnected && !el.hidden);
  if (list.length === 0) return change();
  const doc = list[0].ownerDocument;
  const win = doc.defaultView;
  if (reducedMotion(win) || doc.hidden) return change();
  const before = new Map(list.map((el) => [el, el.getBoundingClientRect().top]));
  flipping = true;
  let result;
  try {
    result = change();
  } finally {
    flipping = false;
  }
  let timing = null;
  for (const [el, top] of before) {
    if (!el.isConnected || el.hidden) continue;
    const box = el.getBoundingClientRect();
    const dy = top - box.top;
    if (Math.abs(dy) < 0.5 || box.height === 0) continue;
    // Off the screen either way: nobody sees it move.
    if ((box.bottom < 0 && box.bottom + dy < 0) || (box.top > win.innerHeight && box.top + dy > win.innerHeight)) continue;
    timing ??= { duration: parseFloat(token(doc, "--dur-gentle")) || 290, easing: token(doc, "--ease-gentle") || "ease-out", composite: "add" };
    el.animate([{ transform: `translateY(${dy}px)` }, { transform: "translateY(0px)" }], timing);
  }
  return result;
}

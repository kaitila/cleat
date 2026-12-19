// When a press on Allow counts (D0093). A wrong Allow can't be taken back, and the buttons come up where
// something else was just pressed. So a press counts only once they have stood still, in view, for a
// moment: the wait starts again each time they come into view or move, for a click and for a key alike.
// They are not laid under the pointer that led to them. Any page may use it: it knows only the root it
// is given and the elements it is told to watch, and no page's state.

/** A pointer that moved this far from where it pressed is no longer on that press. */
const AWAY = 8;

/** A press that isn't taken shows for at least this long that it wasn't (ms). */
const EARLY_MS = 400;
/** A click later than this after the pointer was let go isn't that press's (ms). */
const LATE_MS = 700;

/** Where an element is laid out inside `root`, scrolling counted and animations not: what it settles at. */
function placeIn(el, root) {
  let [x, y] = [0, 0];
  for (let e = el; e && e !== root; e = e.offsetParent) {
    x += e.offsetLeft;
    y += e.offsetTop;
  }
  for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
    x -= p.scrollLeft;
    y -= p.scrollTop;
  }
  return { x, y, width: el.offsetWidth, height: el.offsetHeight };
}

/**
 * The guard of the requests in `panel`, a positioned element. `wait`: how long their buttons must have
 * stood still (ms). `shown()`: whether the panel is in front of the person. Returns {
 *   watch(el, button, moved): guards a request's element; `button` is the one that allows; `moved`:
 *     it has just been put somewhere else, so it waits again even if it lies where it did,
 *   look(): call it after anything that may have shown or moved one (a render, a scroll),
 *   takes(el, event): whether a click on one of its buttons counts
 * }
 * The page draws three attributes of a request's element: data-arming while its buttons wait (no
 * pointer events on them), data-early after a press that was not taken, until they are live (paler),
 * and data-aside when its button would lie where the pointer just pressed (laid somewhere else; a page
 * without a rule for it only leaves them there). At rest there is no timer.
 */
export function pressGuard(panel, { wait, shown }) {
  const view = panel.ownerDocument.defaultView;
  /** el -> { button, place, from (when presses count), timer, sign } for each request in the panel. */
  const items = new Map();
  /** Where the pointer last pressed something that isn't a request, while it has not moved away. */
  let pressed = null;
  /** The pointer's press under way: its request (or null), whether its buttons were live, when it was let go. */
  let press = null;
  /** The run of clicks under way, as the browser counts them: the request it began on, and whether an earlier press of it found its buttons live. */
  let run = { on: null, live: false, before: false };

  const live = (item) => view.performance.now() >= item.from;

  /** Shows that a press came too early. */
  function early(el, item) {
    el.setAttribute("data-early", "");
    view.clearTimeout(item.sign);
    const left = item.from - view.performance.now();
    item.sign = view.setTimeout(() => el.removeAttribute("data-early"), Number.isFinite(left) ? Math.max(left, EARLY_MS) : EARLY_MS);
  }

  function lookAt(el, item) {
    const now = view.performance.now();
    const visible = shown() && el.isConnected && item.button.offsetParent !== null;
    if (!visible) {
      item.place = null;
      item.from = Infinity;
      if (!el.isConnected) {
        view.clearTimeout(item.timer);
        view.clearTimeout(item.sign);
        el.removeAttribute("data-early");
        items.delete(el);
      }
      return;
    }
    let at = placeIn(item.button, panel);
    // It has just come into view: in its usual place, unless that is where the pointer pressed.
    if (item.place === null) {
      el.removeAttribute("data-aside");
      at = placeIn(item.button, panel);
    }
    if (pressed && pressed.x >= at.x - AWAY && pressed.x <= at.x + at.width + AWAY && pressed.y >= at.y - AWAY && pressed.y <= at.y + at.height + AWAY) {
      el.toggleAttribute("data-aside");
      at = placeIn(item.button, panel);
    }
    const place = `${Math.round(at.x)},${Math.round(at.y)}`;
    if (place === item.place) return;
    item.place = place;
    item.from = now + wait;
    el.setAttribute("data-arming", "");
    view.clearTimeout(item.timer);
    const armed = () => {
      lookAt(el, item);
      const left = item.from - view.performance.now();
      if (left <= 0) el.removeAttribute("data-arming");
      else if (Number.isFinite(left)) item.timer = view.setTimeout(armed, left);
    };
    item.timer = view.setTimeout(armed, wait);
  }
  function look() {
    for (const [el, item] of [...items]) lookAt(el, item);
  }

  /** The request an event is in, or null. */
  const requestOf = (e) => {
    for (let el = e.target instanceof view.Element ? e.target : null; el && el !== panel; el = el.parentElement) if (items.has(el)) return el;
    return null;
  };
  const within = (e, el) => {
    const r = el.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  };

  view.addEventListener("pointerdown", (e) => {
    const inside = requestOf(e);
    press = { on: inside, live: false, up: 0 };
    if (inside) {
      // Not only where it is let go: the press itself must have begun on buttons that stood still.
      const item = items.get(inside);
      lookAt(inside, item);
      press.live = live(item);
      // The buttons take no pointer yet, so this is all that sees a press on them.
      if (!press.live && within(e, item.button)) early(inside, item);
      pressed = null;
      return;
    }
    const box = panel.getBoundingClientRect();
    pressed = { x: e.clientX - box.left, y: e.clientY - box.top };
  }, true);
  view.addEventListener("pointerup", () => press && (press.up = view.performance.now()), true);
  view.addEventListener("pointercancel", () => (press = null), true);
  view.addEventListener("mousedown", (e) => {
    if (e.detail <= 1) run = { on: press?.on ?? null, live: false, before: false };
    run.before = run.live;
    if (press?.live && press.on === run.on) run.live = true;
  }, true);
  view.addEventListener("pointermove", (e) => {
    if (!pressed) return;
    const box = panel.getBoundingClientRect();
    if (Math.hypot(e.clientX - box.left - pressed.x, e.clientY - box.top - pressed.y) > AWAY) pressed = null;
  }, { capture: true, passive: true });

  return {
    watch(el, button, moved = false) {
      if (items.has(el) && !moved) return;
      view.clearTimeout(items.get(el)?.timer);
      view.clearTimeout(items.get(el)?.sign);
      el.removeAttribute("data-early");
      items.set(el, { button, place: null, from: Infinity, timer: 0, sign: 0 });
      // A key held since before: its repeats press nothing here.
      if (!el.hasAttribute("data-guarded")) {
        el.setAttribute("data-guarded", "");
        el.addEventListener("keydown", (e) => e.repeat && e.target.closest("button") && (e.key === "Enter" || e.key === " ") && e.preventDefault());
      }
    },
    look,
    takes(el, event) {
      const item = items.get(el);
      if (!item) return false;
      lookAt(el, item);
      // A key's click has no detail; a screen reader's or voice control's has no pointer before it.
      const by = event.detail > 0 && press && !(press.up && view.performance.now() - press.up > LATE_MS) ? press : null;
      press = null;
      // The second click of a double click belongs to the first. A run of clicks counts when all of it
      // was on this request and the press before this one already found its buttons live.
      const ok = live(item) && (!by || (by.on === el && by.live && (event.detail === 1 || (run.on === el && run.before))));
      if (!ok) early(el, item);
      return ok;
    },
  };
}

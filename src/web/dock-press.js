// Who may press Allow in the dock, and when (D0093). A wrong Allow can't be taken back, and in an
// island this small the buttons come up where something else was just pressed. So a press counts only
// once the buttons have stood still, in view, for ASK_GUARD_MS: the wait starts again each time they
// come into view or move, for a click and for a key alike. And they are not laid under the pointer
// that led to them.

/** A pointer that moved this far from where it pressed is no longer on that press. */
const AWAY = 8;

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
 * The guard of the requests in `panel`. `shown()`: whether the panel is in front of the person.
 * Returns {
 *   watch(el, button, moved): guards a request's element; `button` is the one that allows; `moved`:
 *     it has just been put somewhere else, so it waits again even if it lies where it did,
 *   look(): call it after anything that may have shown or moved one,
 *   takes(el, event): whether a click on one of its buttons counts
 * }
 * While one waits, its element has data-arming. At rest there is no timer.
 */
export function pressGuard(panel, { wait, shown }) {
  const view = panel.ownerDocument.defaultView;
  /** el -> { button, place, from (when presses count), timer, down } for each request in the panel. */
  const items = new Map();
  /** Where the pointer last pressed something that isn't a request, while it has not moved away. */
  let pressed = null;

  function lookAt(el, item) {
    const now = view.performance.now();
    const visible = shown() && el.isConnected && item.button.offsetParent !== null;
    if (!visible) {
      item.place = null;
      item.from = Infinity;
      if (!el.isConnected) {
        view.clearTimeout(item.timer);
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

  view.addEventListener("pointerdown", (e) => {
    const inside = e.target instanceof view.Element ? e.target.closest(".ask") : null;
    if (inside && items.has(inside)) {
      // Not only where it is let go: the press itself must have begun on buttons that stood still.
      const item = items.get(inside);
      lookAt(inside, item);
      item.down = view.performance.now() >= item.from;
      pressed = null;
      return;
    }
    const box = panel.getBoundingClientRect();
    pressed = { x: e.clientX - box.left, y: e.clientY - box.top };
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
      items.set(el, { button, place: null, from: Infinity, timer: 0, down: false });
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
      if (view.performance.now() < item.from) return false;
      // The second click of a double click belongs to the first; a key's click has no detail.
      return event.detail === 0 || (event.detail === 1 && item.down);
    },
  };
}

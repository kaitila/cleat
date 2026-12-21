// What changes in place crosses over instead of being cut (docs/design.md, "Motion"): the old one, a
// copy laid where it was, fades away (base.css, .gone) while the new one fades in (.came). The copy is
// only looked at: hidden from a screen reader, never pressed, and gone when its fade ends. Nothing here
// travels, so it is the same under reduced motion: a plain cross-fade.

/**
 * Lays a copy of `el`'s words as they are drawn now over their place in `within`, a positioned
 * ancestor, and lets it fade. `was` names the look it keeps (base.css, .gone[data-was]), `look` adds
 * shared classes ("muted", "strong"), `tone` is its colour's (el's data-tone unless given). `box`:
 * where it was, when it has already moved (a getBoundingClientRect taken before the change).
 */
export function fadeAway(el, within, { was = "", look = "", tone = el.dataset?.tone ?? "", box = null } = {}) {
  const doc = el.ownerDocument;
  if (doc.hidden || !within?.isConnected) return null;
  const at = box ?? el.getBoundingClientRect();
  if (!at.width || !at.height || !el.textContent) return null;
  const base = within.getBoundingClientRect();
  const copy = doc.createElement("span");
  copy.className = `gone ${look}`.trim();
  if (was) copy.dataset.was = was;
  if (tone) copy.dataset.tone = tone;
  copy.textContent = el.textContent;
  copy.setAttribute("aria-hidden", "true");
  copy.style.setProperty("--gone-x", `${at.left - base.left - within.clientLeft + within.scrollLeft}px`);
  copy.style.setProperty("--gone-y", `${at.top - base.top - within.clientTop + within.scrollTop}px`);
  copy.style.setProperty("--gone-w", `${at.width}px`);
  copy.style.setProperty("--gone-h", `${at.height}px`);
  within.append(copy);
  const end = () => copy.remove();
  const fade = copy.getAnimations()[0];
  if (fade) fade.finished.then(end, end);
  else end();
  return copy;
}

/** Plays `el`'s fade in from its start: the new words of something that changed in place. */
export function fadeIn(el) {
  settle(el, "came");
}

/**
 * Plays the CSS animation `name` that the class `name` gives `el`, from its start, and takes the class
 * away when it has played: an element moved in the list later (insertBefore) doesn't play it again.
 */
export function settle(el, name) {
  const own = () => el.getAnimations().filter((a) => typeof a.animationName === "string");
  if (el.classList.contains(name)) {
    for (const a of own()) {
      a.cancel();
      a.play();
    }
  } else el.classList.add(name);
  const running = own();
  if (!running.length) return void el.classList.remove(name);
  void Promise.allSettled(running.map((a) => a.finished)).then(() => {
    if (own().every((a) => a.playState === "finished" || a.playState === "idle")) el.classList.remove(name);
  });
}

/** Whether `el` is drawn now: connected, not hidden, with a box. */
export const inSight = (el) => el.isConnected && !el.hidden && el.getClientRects().length > 0;

/**
 * Sets the words of `el`, crossing over from the old ones when they are in sight: they fade where they
 * were, in `within` (fadeAway's options in `away`), as the new ones fade in.
 */
export function crossText(el, text, within, away = {}) {
  if (el.textContent === text) return;
  const old = el.textContent !== "" && inSight(el);
  if (old) fadeAway(el, within, away);
  el.textContent = text;
  if (old && text) fadeIn(el);
}

// ---------- moving: a FLIP that keeps its momentum's place ----------

/** The glide each element is on, so a new one starts from where the old one has it, never over it. */
const gliding = new WeakMap();

/** A spring of base.css as WAAPI timing: `--ease-<name>` over `--dur-<name>`. */
export function spring(doc, name) {
  const style = getComputedStyle(doc.documentElement);
  return { easing: style.getPropertyValue(`--ease-${name}`).trim() || "linear", duration: parseFloat(style.getPropertyValue(`--dur-${name}`)) || 0 };
}

/** Where each element is drawn now, its glide under way included: the "first" of a FLIP. */
export function places(els) {
  const at = new Map();
  for (const el of els) if (el?.isConnected) at.set(el, el.getBoundingClientRect());
  return at;
}

/**
 * The "last, invert, play" of a FLIP: each element of `before` still on the page goes from where it
 * was drawn to where it is now laid out, on `timing`. One already gliding is taken from where it is
 * seen, so an interrupted move turns towards its new place and never jumps back to start again.
 */
export function glideFrom(before, timing) {
  if (!timing.duration) return;
  const live = [...before].filter(([el]) => el.isConnected);
  // Off every glide first, then measured all at once: one layout, not one per row.
  for (const [el] of live) gliding.get(el)?.cancel();
  const now = live.map(([el, was]) => [el, was, el.getBoundingClientRect()]);
  for (const [el, was, is] of now) {
    const dx = was.left - is.left;
    const dy = was.top - is.top;
    if (Math.abs(dy) < 0.5 && Math.abs(dx) < 0.5) {
      gliding.delete(el);
      continue;
    }
    const move = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], timing);
    gliding.set(el, move);
    move.finished.then(() => gliding.get(el) === move && gliding.delete(el), () => {});
  }
}

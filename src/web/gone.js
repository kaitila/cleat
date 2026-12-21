// What changes in place crosses over instead of being cut (docs/design.md, "Motion"): the old one, a
// copy laid where it was, fades away (base.css, .gone) while the new one fades in (.came). The copy is
// only looked at: hidden from a screen reader, never pressed, and gone when its fade ends. Nothing here
// travels, so it is the same under reduced motion: a plain cross-fade.
import { easeAt, setOff, springOf } from "./motion.js";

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

// ---------- moving: a FLIP that keeps its momentum ----------

/** The glide each element is on, and how far it goes, so a new one starts from where the old one has it and at its speed. */
const gliding = new WeakMap();

/** A spring of base.css as WAAPI timing: `--ease-<name>` over `--dur-<name>`. */
export function spring(doc, name) {
  const style = getComputedStyle(doc.documentElement);
  return { easing: style.getPropertyValue(`--ease-${name}`).trim() || "linear", duration: parseFloat(style.getPropertyValue(`--dur-${name}`)) || 0 };
}

/**
 * How fast `move` carries what it moves now: its progress per second, the slope of its `linear()`
 * easing where it is over its duration. 0 when it isn't under way (waiting, done, another easing).
 */
function pace(move) {
  if (move.playState !== "running" || move.playbackRate !== 1) return 0;
  const { delay = 0, duration, easing } = move.effect?.getTiming() ?? {};
  const t = Number(move.currentTime ?? 0) - delay;
  if (!(duration > 0) || t <= 0 || t >= duration) return 0;
  return (easeAt(easing, t / duration)?.slope ?? 0) / (duration / 1000);
}

/**
 * The timing for a move of `way` (its length, from where it starts to where it ends) that takes over
 * from one cut short while going at `speed` along it (both in the same unit, speed per second): the
 * spring of `timing` set off at that speed (motion.js, setOff), so it neither stops nor starts again
 * from rest. `timing` itself when that spring isn't one of base.css's (under reduced motion it is a
 * plain `linear`, and nothing travels) or there is no speed to keep.
 */
function goingOn(timing, speed, way) {
  const name = springOf(timing.easing);
  if (!name || !speed || Math.abs(way) < 0.5) return timing;
  return { ...timing, ...setOff(name, speed / way) };
}

/**
 * Starts `move` at the time of the frame last drawn, where what it takes over from was seen, instead of
 * at the next one: a new animation is held at its start for its first frame, which, with a speed
 * to keep, reads as a stop.
 */
function startNow(move) {
  const now = move.timeline?.currentTime;
  if (now !== null && now !== undefined) move.startTime = now;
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
 * seen and at the speed it has there, so an interrupted move turns towards its new place with its
 * momentum: it never jumps back to start, nor stops dead to start again from rest.
 */
export function glideFrom(before, timing) {
  if (!timing.duration) return;
  const live = [...before].filter(([el]) => el.isConnected);
  // Off every glide first, its speed noted, then measured all at once: one layout, not one per row.
  const speeds = new Map();
  for (const [el] of live) {
    const was = gliding.get(el);
    if (!was) continue;
    const v = pace(was.move);
    // The glide draws it at (dx, dy)·(1 − eased): it goes the other way to its offset.
    if (v) speeds.set(el, { x: -was.dx * v, y: -was.dy * v });
    was.move.cancel();
  }
  const now = live.map(([el, was]) => [el, was, el.getBoundingClientRect()]);
  for (const [el, was, is] of now) {
    const dx = was.left - is.left;
    const dy = was.top - is.top;
    if (Math.abs(dy) < 0.5 && Math.abs(dx) < 0.5) {
      gliding.delete(el);
      continue;
    }
    // Its speed towards the new place, along the way it now goes (from the offset to none).
    const v = speeds.get(el);
    const way = Math.hypot(dx, dy);
    const move = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], v ? goingOn(timing, -(v.x * dx + v.y * dy) / way, way) : timing);
    // Going on from the frame it was seen in, not held there a frame for its start.
    if (v) startNow(move);
    gliding.set(el, { move, dx, dy });
    move.finished.then(() => gliding.get(el)?.move === move && gliding.delete(el), () => {});
  }
}

/**
 * The CSS transitions of `props` (registered lengths, as the island's --island-w and --island-h) on each
 * of `els` keep their speed when a change cuts them short. Call it before the change; call what it
 * gives back after. A transition the change starts where one was under way goes on at that one's
 * speed, on its own spring set off at that speed and with no delay: a change of mind turns the move
 * round with its weight, where a transition alone would stop dead and start again from rest. What
 * wasn't moving (still waiting, or done) keeps its CSS timing, delay and all.
 */
export function keepSpeed(els, props) {
  const under = [];
  for (const el of els) {
    for (const a of el.getAnimations()) {
      if (!props.includes(a.transitionProperty)) continue;
      const v = pace(a);
      if (!v) continue;
      const [from, to] = a.effect.getKeyframes().map((k) => parseFloat(k[a.transitionProperty]));
      if (Number.isFinite(from) && Number.isFinite(to)) under.push({ el, was: a, prop: a.transitionProperty, speed: (to - from) * v });
    }
  }
  return () => {
    for (const { el, was, prop, speed } of under) {
      // The style worked out: the change's transitions are there.
      getComputedStyle(el).getPropertyValue(prop);
      const next = el.getAnimations().find((a) => a.transitionProperty === prop && a !== was && a.playState !== "finished");
      if (!next) continue;
      const [from, to] = next.effect.getKeyframes().map((k) => parseFloat(k[prop]));
      const timing = next.effect.getTiming();
      const going = goingOn(timing, speed, to - from);
      if (going === timing) continue;
      next.effect.updateTiming({ easing: going.easing, duration: going.duration, delay: 0 });
      startNow(next);
    }
  };
}

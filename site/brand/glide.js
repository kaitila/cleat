// How the brand page moves (D0092, D0112): pure functions of a state, no DOM, so they can be tested and tuned.
// The page is a heavy body on a critically damped spring. A push of the wheel doesn't move it: it moves
// what the body hangs from, one slide on, and the body follows: slow to start, carrying, then landing on
// the slide with no bounce. Positions are in slides (0 is the first), times in milliseconds.

/** The feel. Heavier: more MASS. Quicker: more PULL. The landing never bounces while DAMPING is 1 or more. */
export const FEEL = {
  MASS: 1.5,
  PULL: 66,
  /** 1 is critical: the quickest landing that never goes past the slide. */
  DAMPING: 1,
  /** How long what it hangs from takes to move off: the softness of the start. */
  LAG: 80,

  /** Pixels of push that make a slide. Less than this leans the page that far, and it settles back. */
  THRESHOLD: 40,
  /** Every so many pixels more in the same push carry one slide further, up to CARRY_MOST in all. */
  CARRY_EVERY: 2200,
  CARRY_MOST: 3,
  /** A mouse wheel's notch counts for this much more: it comes rarely, not every frame. */
  NOTCH_WEIGHT: 4.4,
  /** The most one event counts for, and a line in pixels (Firefox counts a mouse's wheel in lines). */
  MOST: 240,
  LINE: 36,

  /** Quiet for this long: the next event is a new push. */
  GAP: 150,
  /** A push whose strength falls under this share of its peak is over: what follows is the trackpad's inertia. */
  DECAY: 0.55,
  /** Inertia only ever fades. Rising to this many times its lowest, twice running, is a new push... */
  RISE: 1.8,
  /** ...if the one before began at least this long ago: an uneven push is not two. */
  APART: 200,

  /** A finger's throw is judged by where its speed would take the page in this many seconds... */
  THROW: 0.4,
  /** ...but this fast, in pages a second, is a flick: on to the next page, however far it was dragged. */
  FLICK: 0.35,
  /** On a page taller than the window, a throw that goes past its end by less than this stops at that end. */
  PAST: 0.35,
  /** The most of a throw's speed it keeps: 1 is all it can have without going past the page it lands on. Less is heavier. */
  KEEP: 0.7,
};

const FRAME = 16;
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

/** At rest on slide `at` of `count`. */
export const rest = (count, at = 0) => ({ last: count - 1, x: at, v: 0, hook: at, goal: at, lean: 0, push: null });

/** Off to slide `goal`, keeping the speed it has. */
export const aim = (s, goal) => ({ ...s, goal: clamp(goal, 0, s.last), lean: 0, push: s.push && { ...s.push, done: true } });

export const still = (s) => s.x === s.goal && s.v === 0 && s.hook === s.goal && s.lean === 0;

/** A wheel event's delta in pixels, whatever it was counted in. */
export function pixels(delta, mode, page, feel = FEEL) {
  const px = delta * (mode === 1 ? feel.LINE : mode === 2 ? page : 1);
  return clamp(px, -feel.MOST, feel.MOST);
}

/** One wheel event: `dy` in pixels(), `at` its time, `page` a slide's height in pixels. */
export function wheel(s, { dy, at, page }, feel = FEEL) {
  const size = Math.abs(dy);
  if (!size) return s;
  const dir = Math.sign(dy);
  const was = s.push;
  const gap = was ? at - was.at : Infinity;
  // Strength, as pixels a frame: a late frame brings two events' worth in one, which is not a harder push.
  const rate = (size / clamp(gap, 8, 50)) * FRAME;
  const fresh = (sum, count = 1) => ({ dir, sum, count, from: s.goal, began: at, at, size, level: rate, peak: rate, low: rate, tail: false, rising: 0, done: false });

  let push;
  if (!was) push = fresh(size);
  else if (dir !== was.dir) {
    // A pixel or two the other way is the finger settling, not a push.
    if (size < 3 && gap < feel.GAP) return s;
    push = fresh(size);
  } else if (gap > feel.GAP && !(was.tail && gap < 400 && size <= was.size * 1.25)) push = fresh(size);
  else {
    const level = (was.level + rate) / 2;
    const peak = Math.max(was.peak, level);
    const tail = was.tail || level < peak * feel.DECAY;
    const low = tail ? Math.min(was.tail ? was.low : level, level) : level;
    const rising = was.tail && rate > was.low * feel.RISE && rate > was.low + 4 ? was.rising + 1 : 0;
    if (rising >= 2 && at - was.began > feel.APART) push = fresh(size + was.size, 2);
    else {
      const notch = size >= 60 && gap >= 25;
      push = { ...was, at, size, level, peak, low, tail, rising, count: was.count + 1, sum: was.sum + (tail ? 0 : size * (notch ? feel.NOTCH_WEIGHT : 1)) };
    }
  }
  return carry({ ...s, push }, page, feel);
}

/** Where the push under way has got the page to: a slide or more on, or only a lean. */
function carry(s, page, feel) {
  const { push } = s;
  if (push.done) return s;
  if (push.sum < feel.THRESHOLD) return { ...s, lean: push.tail ? 0 : (push.dir * push.sum) / page };
  // Never more than CARRY_MOST ahead of where the page is, but a push that goes on and on keeps going.
  const steps = Math.min(1 + Math.floor(push.sum / feel.CARRY_EVERY), feel.CARRY_MOST + Math.floor(Math.abs(s.x - push.from)));
  const goal = push.from + push.dir * steps;
  const ahead = clamp(goal, Math.ceil(s.x - feel.CARRY_MOST), Math.floor(s.x + feel.CARRY_MOST));
  return { ...s, lean: 0, goal: clamp(ahead, 0, s.last) };
}

/** `dt` later, at time `at`. */
export function step(s, dt, at, feel = FEEL) {
  let { x, v, hook, goal, lean, push } = s;
  if (push && lean && at - push.at > feel.GAP / 2) {
    // It stopped short of a slide. One lone event is a slow notch of a mouse's wheel on a Mac, which is
    // only a few pixels there: that is a whole push. Anything else settles back.
    if (push.count === 1 && push.size >= 4) goal = clamp(push.from + push.dir, 0, s.last);
    lean = 0;
    push = { ...push, done: true };
  }
  const to = clamp(goal + lean, 0, s.last);
  const drag = feel.DAMPING * 2 * Math.sqrt(feel.PULL * feel.MASS);
  const parts = Math.max(1, Math.ceil(dt / 4));
  const h = dt / parts / 1000;
  for (let i = 0; i < parts; i++) {
    hook += (to - hook) * (1 - Math.exp((-h * 1000) / feel.LAG));
    v += ((feel.PULL * (hook - x) - drag * v) / feel.MASS) * h;
    x += v * h;
  }
  x = clamp(x, 0, s.last);
  // Under half a pixel off and all but stopped: it is there.
  if (!lean && Math.abs(goal - x) < 0.0003 && Math.abs(v) < 0.004) [x, v, hook] = [goal, 0, goal];
  return { ...s, x, v, hook, goal, lean, push };
}

// ---------- a finger ----------
// On a phone a page can be taller than the window. So a page is given as where it may rest, [from, to]: from
// its top in the window's to its end in the window's, one and the same place for a page that fits.

/** The page that place `x` is on, or has last left. */
export function on(x, stops) {
  let at = 0;
  for (const [i, [from]] of stops.entries()) if (x >= from - 1e-6) at = i;
  return at;
}

/** Where `x` is in whole pages with a fraction: a tall page counts as one place from its top to its end. */
export function along(x, stops) {
  const i = on(x, stops);
  const next = stops[i + 1];
  if (!next || x <= stops[i][1]) return i;
  return i + Math.min(1, (x - stops[i][1]) / (next[0] - stops[i][1]));
}

/** Where the page comes to rest when it is let go at `x` with speed `v` (pages a second, 0 for none). */
export function land(x, v, stops, feel = FEEL) {
  const i = on(x, stops);
  const [from, to] = stops[i];
  const before = stops[i - 1]?.[1] ?? from;
  const next = stops[i + 1]?.[0] ?? to;
  const thrown = x + v * feel.THROW;
  const flick = Math.abs(v) >= feel.FLICK;
  if (x <= to + 1e-6) {
    // On a page. One that fits has nothing more to show; a tall one is moved about in, up to its ends.
    const past = flick && to - from < 0.1 ? 0 : feel.PAST;
    if (thrown < from) return from - thrown >= past ? before : from;
    if (thrown > to) return thrown - to >= past ? next : to;
    return thrown;
  }
  // Between two.
  if (flick) return v > 0 ? next : to;
  return thrown - to < next - thrown ? to : next;
}

/** A finger has the page at `x`: it goes nowhere by itself. */
export const hold = (s, x) => ({ ...s, x, v: 0, hook: x, goal: x, lean: 0, push: null });

/**
 * The finger lets go of it. It carries on at the finger's speed, with no jolt, and the spring brings it in.
 * `bound` is where it was going when the finger caught it: a second flick that way is one page further.
 */
export function release(s, v, stops, feel = FEEL, bound = s.x) {
  const again = Math.abs(v) >= feel.FLICK && v * (bound - s.x) > 0;
  const goal = land(again ? bound : s.x, v, stops, feel);
  const left = goal - s.x;
  const pace = Math.sqrt(feel.PULL / feel.MASS);
  const speed = v * left > 0 ? Math.sign(v) * Math.min(Math.abs(v), feel.KEEP * pace * Math.abs(left)) : 0;
  // Hung this far ahead, the pull is just what the drag takes: it neither speeds up nor slows down yet.
  const ahead = (2 * feel.DAMPING * speed) / pace;
  return { ...s, v: speed, hook: s.x + Math.sign(left) * Math.min(Math.abs(ahead), Math.abs(left)), goal, lean: 0, push: null };
}

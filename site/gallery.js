// The light in the landing page's gallery (D0102): how much of a room is seen from where the page is. Pure
// sums, no DOM, so they can be tested and tuned. Places are in rooms: 2.5 is halfway from the third to the fourth.
import { FEEL as SLIDES } from "./brand/glide.js";

/** The brand page's scroll, heavier: about a second from one work to the next, where a slide there takes two thirds of one. */
export const FEEL = { ...SLIDES, MASS: 2.5, PULL: 60, LAG: 120 };

/** When things happen on the way from one room (0) to the next (1). The work has sunk into its wall before
    the next one surfaces, so two are never seen through each other; the wall changes under both. */
export const WAY = {
  /** The old work goes between these... */
  SINKS: [0.06, 0.5],
  /** ...the wall turns into the next one's... */
  TURNS: [0.16, 0.84],
  /** ...and the next work comes. */
  SURFACES: [0.48, 0.96],
  /** Its words go before it, and come after. */
  WORDS: [0.04, 0.4],
};

const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
/** From 0 at `from` to 1 at `to`, slow at both ends. */
const ease = ([from, to], n) => {
  const t = clamp((n - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Room `i` of `count`, with the page at `at`. The first is lit from the start, and the last stays lit. */
export function light(i, at, count) {
  const d = clamp(i - at, -1, 1);
  const coming = i === 0 ? 1 : 1 - d;
  const gone = i === count - 1 ? 0 : -d;
  return {
    /** 1 a screen below, 0 here, -1 gone by. */
    d,
    wall: ease(WAY.TURNS, coming),
    work: ease(WAY.SURFACES, coming) * (1 - ease(WAY.SINKS, gone)),
    words: 1 - ease(WAY.WORDS, Math.abs(d)),
  };
}

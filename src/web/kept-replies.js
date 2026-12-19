// What was typed and queued in a reply box, over a reload (D0054, D0066, D0093): the page reloads itself when the runner
// serves new pages, and a reply half written, a queued one and their pictures must not go with it.
// They go into this window's sessionStorage as the page goes away, and are taken out of it, once, as
// it comes back, before anything can be sent: nothing is kept in two places, so nothing goes in twice.
// A queued reply that was on its way just then comes back paused: whether it goes again is the person's word.
import { withoutImage } from "./reply-box.js";

/** No reload this soon after a key: somebody is writing. */
export const TYPING_MS = 3000;
/** A queue away longer than a reload takes doesn't go on by itself. */
export const AWAY_MS = 60_000;

const isText = (x) => typeof x === "string";
const entries = (x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.entries(x) : []);

/**
 * What to keep, as JSON, or null when there is nothing. `texts`: [[session, text]]; `box`: replyBox's
 * keep(). A picture that never reached the runner can't be kept: its "[Image #n]" goes.
 */
export function packReplies({ texts, box, selected = null, now = Date.now() }) {
  const typed = {};
  const pictures = {};
  for (const [id, words] of texts) {
    const paths = box.pictures[id] ?? [];
    let text = words;
    for (let n = paths.length; n >= 1; n--) if (!paths[n - 1]) text = withoutImage(text, n);
    if (text) typed[id] = text;
    if (text && paths.some(Boolean)) pictures[id] = paths.filter(Boolean);
  }
  if (!Object.keys(typed).length && !Object.keys(box.queues).length) return null;
  return JSON.stringify({ at: now, selected, typed, pictures, queues: box.queues });
}

/** What was kept, checked: { selected, typed: [[session, text]], pictures, queues }. Empty for anything else. */
export function unpackReplies(json, now = Date.now()) {
  let kept = null;
  try {
    kept = JSON.parse(json ?? "null");
  } catch {
    // Not ours: nothing was kept.
  }
  const away = !(now - kept?.at < AWAY_MS);
  return {
    selected: isText(kept?.selected) ? kept.selected : null,
    typed: entries(kept?.typed).filter(([, text]) => isText(text)),
    pictures: Object.fromEntries(entries(kept?.pictures).filter(([, paths]) => Array.isArray(paths) && paths.every(isText))),
    queues: Object.fromEntries(
      entries(kept?.queues)
        .map(([id, q]) => [id, { paused: (isText(q?.paused) && q.paused) || (away ? "away" : ""), items: (Array.isArray(q?.items) ? q.items : []).filter((i) => isText(i?.prompt) && Array.isArray(i.images) && i.images.every(isText)) }])
        .filter(([, q]) => q.items.length),
    ),
  };
}

/**
 * Keeps a page's replies over a reload. `key`: the page's own name in sessionStorage; `typed`: its Map
 * of session -> text not shown now; `selected()`: the session whose text is in the field `text`;
 * `sending()`: one is on its way. What was kept is back in `typed` and the box when this returns.
 */
export function keepReplies({ key, box, text, typed, selected, sending }) {
  const storage = () => {
    try {
      return window.sessionStorage;
    } catch {
      return undefined;
    }
  };
  let typedAt = 0;
  let waiting = 0;
  text.addEventListener("input", () => (typedAt = Date.now()));

  const kept = unpackReplies(storage()?.getItem(key));
  storage()?.removeItem(key);
  for (const [id, words] of kept.typed) typed.set(id, words);
  box.restore(kept);

  window.addEventListener("pagehide", () => {
    const id = selected();
    const texts = [...typed].filter(([other]) => other !== id);
    if (id) texts.push([id, text.value]);
    const json = packReplies({ texts, box: box.keep(), selected: id });
    try {
      if (json) storage()?.setItem(key, json);
    } catch {
      // No room for it: nothing more can be done here.
    }
  });
  // The page itself came back, with all it held: what was kept would be a second copy.
  window.addEventListener("pageshow", (e) => e.persisted && storage()?.removeItem(key));

  const quiet = () => Date.now() - typedAt >= TYPING_MS && !sending() && !box.busy();
  return {
    /** The session that was shown, or null. */
    selected: kept.selected,
    /** Nobody is writing, and nothing is on its way. */
    quiet,
    /** Reloads, now (true) or as soon as it is quiet here and, with `also`, elsewhere. */
    reload(also = () => true) {
      clearTimeout(waiting);
      const now = quiet() && also();
      if (now) location.reload();
      else waiting = setTimeout(() => this.reload(also), 1000);
      return now;
    },
  };
}

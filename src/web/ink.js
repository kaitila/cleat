// An answer as it is written (D0093, "Motion"): the markdown drawn into one box and kept there, so
// what is already on the sheet is never made again and never moves. The chat view and the dock use it
// for what came of a turn, while it streams and after.
//
// Three things make the stream read as a steady flow rather than as bursts:
// - Pacing. The text shown runs a little behind the text that came, at a rate that follows the
//   backlog smoothly (a burst is spread over a few frames, a pause eases out), and it stops only
//   between whole words, so a word never starts on one line and jumps to the next as it completes.
// - Holding back what would change shape: a line that is only a list's, a heading's or a quote's
//   marker, a code fence's first line, a table's rows before the line that makes them a table, and
//   a link before it closes. They come once what they are is known, so nothing is drawn as one thing
//   and then as another.
// - Ink. New words come in from the page's colour to their own (base.css, ::highlight(ink-N)): a
//   colour, not an opacity, and no node is made for it. A new block with a ground or a line of its
//   own (a code block, a list item, a table row, a rule) fades in whole.
// Each change is drawn through `around(change)`, so the page can keep what is under the box where it
// was and let it glide (follow.js, flip). With nothing to write, no frame is asked for.
import { renderMarkdown } from "./markdown.js";

/** The steps of the ink, from the page's colour to the text's: base.css has one ::highlight(ink-N) for each. */
export const INK_LEVELS = 8;
/** A word as long as this (a URL, a path) is shown as it comes rather than held back whole. */
const LONG_WORD = 48;
/** A link waits this long at most for its close before it is shown as it is. */
const LINK_WAIT = 200;
/** What a reader can follow: the slowest the backlog is let out, in characters a second. */
const MIN_RATE = 40;

const space = (c) => c === undefined || /\s/.test(c);

/**
 * Where the text shown may end, at `at` or before it: between words, never on a marker alone, a fence
 * not yet opened, a table not yet known or a link not yet closed. `streaming`: more is to come; once
 * all has come, all of it may be shown. Pure.
 */
export function revealCut(text, at, streaming) {
  const length = text.length;
  let cut = Math.max(0, Math.min(at, length));
  if (cut === length && !streaming) return length;
  // Between words: inside one, back to its start (a very long one is shown as it comes).
  const inside = (i) => i > 0 && !space(text[i - 1]) && (i < length ? !space(text[i]) : streaming);
  if (inside(cut)) {
    let start = cut;
    while (start > 0 && !space(text[start - 1])) start--;
    if (cut - start <= LONG_WORD) cut = start;
  }
  for (let again = true; again && cut > 0; ) {
    again = false;
    const shown = text.slice(0, cut);
    const lineStart = shown.lastIndexOf("\n") + 1;
    const line = shown.slice(lineStart);
    const complete = cut < length && text[cut] === "\n";
    // A marker alone (a list's, a heading's, a quote's, a rule begun), or a fence's first line before its end.
    if (!complete && /^[ \t]*(?:[-*+_#>|~`=\d.)\s]*|(?:`{3,}|~{3,}).*)$/.test(line) && line.trim() !== "") {
      cut = lineStart;
      again = true;
      continue;
    }
    // A table: its rows come once the line under its head says it is one.
    const all = shown.split("\n");
    const ended = all.at(-1) === "";
    const lines = ended ? all.slice(0, -1) : all;
    let k = lines.length;
    while (k > 0 && /^ *\|/.test(lines[k - 1])) k--;
    const run = lines.length - k;
    if (run > 0) {
      const delimiter = (l) => /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/.test(l);
      const secondDone = ended || complete;
      const decided = run >= 3 || (run === 2 && (secondDone || !delimiter(lines[k + 1])));
      if (!decided) {
        cut = lines.slice(0, k).join("\n").length + (k > 0 ? 1 : 0);
        again = true;
        continue;
      }
    }
    // A link or a picture whose bracket is open on this line, and not closed yet.
    const open = line.lastIndexOf("[");
    if (open !== -1 && line.length - open <= LINK_WAIT && !/\]\([^)]*\)/.test(line.slice(open))) {
      const after = line.slice(open);
      // Closed as plain words ("[sic] "), it is not a link to wait for.
      if (!/\][^(]/.test(after)) {
        cut = lineStart + open - (line[open - 1] === "!" ? 1 : 0);
        again = true;
        continue;
      }
    }
  }
  // An emphasis or code mark at the very end is shown with what it marks.
  while (cut > 0 && streaming && /[*_~`]/.test(text[cut - 1]) && (cut === length || space(text[cut]))) cut--;
  return cut;
}

/** A token of base.css as it is now (`--dur-ink`, `--ease`). */
function token(doc, name) {
  return doc.defaultView.getComputedStyle(doc.documentElement).getPropertyValue(name).trim();
}
/** A duration token in seconds. */
function seconds(doc, name, fallback) {
  const value = parseFloat(token(doc, name));
  return Number.isFinite(value) ? value / 1000 : fallback;
}

/** The ink's highlights, one per step, made once for a window. */
function inkHighlights(win) {
  if (win.__inkLevels !== undefined) return win.__inkLevels;
  const highlights = win.CSS?.highlights;
  const Highlight = win.Highlight;
  if (!highlights || typeof Highlight !== "function") return (win.__inkLevels = null);
  const levels = [];
  for (let i = 0; i < INK_LEVELS; i++) {
    const h = new Highlight();
    highlights.set(`ink-${i}`, h);
    levels.push(h);
  }
  // Every ink view of the window shares them: each frame, every view's words are put in their step again.
  return (win.__inkLevels = { levels, views: new Set() });
}

/** Blocks with a ground, a line or a marker of their own: they fade in whole, words and all. */
const WHOLE = new Set(["PRE", "HR", "LI", "TR", "TABLE", "BLOCKQUOTE", "CODE", "DIV", "UL", "OL"]);

/**
 * The view of one answer in `box`. `around(change, done)` runs each change to the box (default: as it
 * is); `done` when the change writes the last of it, so the page can end what it does in the same frame.
 * set(text, { streaming, animate }): what is to be shown; `streaming` while more is to come; `animate`
 * while the turn happens before the person's eyes: new words are paced and inked. Text that doesn't
 * go on from what is shown is drawn anew (at once, or written out from its start when `animate`).
 * clear(): nothing, at once. stop(): whatever is still to come is drawn now, and nothing ticks.
 */
export function inkView(doc, box, { around = (change) => change() } = {}) {
  const win = doc.defaultView;
  let source = "";
  let streaming = false;
  /** Characters of `source` let out so far (fractional), and the cut drawn from them. */
  let pos = 0;
  let shown = 0;
  let drawnStreaming = false;
  let rate = 0;
  let frame = 0;
  let last = 0;
  /** Words still inking: { range, born }. */
  let fresh = [];
  const ink = inkHighlights(win);
  /** The tokens, read once a draw begins: the reduced-motion ones while it is asked for. */
  let times = { ink: 0.24, lag: 0.22, ease: "ease-out" };
  const readTimes = () => (times = { ink: seconds(doc, "--dur-ink", 0.24), lag: seconds(doc, "--dur-ink-lag", 0.22), ease: token(doc, "--ease") || "ease-out" });

  const now = () => win.performance.now();

  function addRange(node, start, end) {
    if (!ink || end <= start) return;
    const range = doc.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    fresh.push({ range, born: now() });
  }
  function addText(node, start = 0) {
    if (node.nodeType === 3) addRange(node, start, node.data.length);
    else for (const child of node.childNodes) addText(child);
  }
  /** A node new to the box: a whole block fades, words ink. */
  function added(node) {
    if (node.nodeType === 1 && WHOLE.has(node.tagName)) {
      node.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: times.ink * 1000, easing: times.ease });
      return;
    }
    if (node.nodeType === 1) for (const child of node.childNodes) added(child);
    else addText(node);
  }
  /** A node that took another's place: what was shown of it stays as it was, the rest inks. */
  function replaced(node, seen) {
    if (seen === 0) return added(node);
    let skip = seen;
    const walk = (n) => {
      if (n.nodeType === 3) {
        const take = Math.min(skip, n.data.length);
        skip -= take;
        addRange(n, take, n.data.length);
      } else for (const child of n.childNodes) walk(child);
    };
    walk(node);
  }

  /** Makes `live`'s children those of `next`, keeping every node that is the same and every word already there. */
  function patch(live, next) {
    const want = [...next.childNodes];
    for (let i = 0; i < want.length; i++) {
      const a = live.childNodes[i];
      const b = want[i];
      if (!a) {
        live.append(b);
        added(b);
      } else if (a.nodeType === 3 && b.nodeType === 3) {
        if (a.data === b.data) continue;
        let p = 0;
        while (p < a.data.length && a.data[p] === b.data[p]) p++;
        if (p === a.data.length) a.appendData(b.data.slice(p));
        else a.replaceData(p, a.data.length - p, b.data.slice(p));
        addRange(a, p, a.data.length);
      } else if (a.nodeType === 1 && b.nodeType === 1 && a.tagName === b.tagName) {
        if (a.isEqualNode(b)) continue;
        for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
        for (const { name, value } of b.attributes) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
        patch(a, b);
      } else {
        const seen = (a.textContent ?? "").length;
        a.replaceWith(b);
        replaced(b, seen);
      }
    }
    while (live.childNodes.length > want.length) live.lastChild.remove();
  }

  function draw(cut, open) {
    shown = cut;
    drawnStreaming = open;
    const next = renderMarkdown(source.slice(0, cut), doc, { streaming: open });
    // `done` (the second argument): this change writes the last of it and gives back the room under it.
    around(() => {
      patch(box, next);
      runway(open);
    }, !open);
  }

  /**
   * While it is written the box keeps a little room under its last line, two lines of it once it has
   * less than one: a new line is written into that room, and what is under the box moves only now and
   * then, by a few lines in one glide, never through words being written. Done, the room is given back.
   */
  let reserve = 0;
  function runway(open) {
    if (!open) {
      reserve = 0;
      box.style.paddingBottom = "";
      return;
    }
    const range = doc.createRange();
    range.selectNodeContents(box);
    const used = box.childNodes.length ? range.getBoundingClientRect().bottom - box.getBoundingClientRect().top : 0;
    const line = parseFloat(win.getComputedStyle(box).lineHeight) || 20;
    if (used + line > reserve) reserve = Math.ceil(used + 2 * line);
    // As padding, not a height: the box's own layout (a grid) is left as it is.
    box.style.paddingBottom = `${Math.max(0, reserve - used)}px`;
  }

  /** Puts each inking word in its step, and lets go of the ones that are done. */
  function inkStep(t) {
    if (!ink) return;
    const span = times.ink * 1000;
    fresh = fresh.filter((f) => !f.range.collapsed && t - f.born < span);
    ink.views.add(view);
    for (const h of ink.levels) h.clear();
    for (const v of ink.views) {
      for (const f of v.inking()) {
        const step = Math.min(INK_LEVELS - 1, Math.floor(((t - f.born) / span) * INK_LEVELS));
        ink.levels[Math.max(0, step)].add(f.range);
      }
    }
    if (fresh.length === 0) ink.views.delete(view);
  }

  function tick(t) {
    frame = 0;
    const dt = last ? Math.min((t - last) / 1000, 0.05) : 1 / 60;
    last = t;
    const length = source.length;
    if (pos < length) {
      // The rate follows the backlog: what is left goes out over about --dur-ink-lag, smoothed so a burst doesn't start at once.
      const lag = times.lag;
      const target = Math.max(MIN_RATE, (length - pos) / lag);
      rate += (target - rate) * (1 - Math.exp(-dt / (lag / 2)));
      pos = Math.min(length, pos + Math.max(rate, MIN_RATE) * dt);
    }
    const cut = revealCut(source, Math.floor(pos), streaming);
    const open = streaming || cut < length;
    if (cut !== shown || open !== drawnStreaming) draw(cut, open);
    inkStep(t);
    // Asks for the next frame only while there is more to let out or ink to dry.
    if (pos < length || (cut < length && !streaming) || fresh.length) frame = win.requestAnimationFrame(tick);
    else {
      rate = 0;
      last = 0;
    }
  }

  function finish() {
    readTimes();
    if (frame) win.cancelAnimationFrame(frame);
    frame = 0;
    last = 0;
    rate = 0;
    pos = source.length;
    const cut = revealCut(source, pos, streaming);
    if (cut !== shown || streaming !== drawnStreaming || box.childNodes.length === 0) draw(cut, streaming || cut < source.length);
    fresh = [];
    if (ink) {
      ink.views.delete(view);
      inkStep(now());
    }
  }

  const view = {
    inking: () => fresh,
    set(text, { streaming: more = false, animate = false } = {}) {
      text = String(text ?? "");
      const goesOn = text.startsWith(source.slice(0, shown));
      if (text === source && more === streaming) return;
      if (!goesOn) {
        source = text;
        streaming = more;
        pos = 0;
        shown = 0;
        fresh = [];
        box.replaceChildren();
        reserve = 0;
        box.style.paddingBottom = "";
        if (!animate) return finish();
      } else {
        source = text;
        streaming = more;
      }
      // Not before the person's eyes, it is all there at once; a reveal under way goes on to its end.
      // Under reduced motion it is paced and inked all the same: a fade, and nothing travels.
      if ((!animate && !frame) || doc.hidden) return finish();
      if (!frame) {
        readTimes();
        frame = win.requestAnimationFrame(tick);
      }
    },
    clear() {
      source = "";
      streaming = false;
      pos = 0;
      shown = 0;
      fresh = [];
      if (frame) win.cancelAnimationFrame(frame);
      frame = 0;
      box.replaceChildren();
      reserve = 0;
      box.style.paddingBottom = "";
      if (ink) {
        ink.views.delete(view);
        inkStep(now());
      }
    },
    stop: finish,
    /** True while more is to come or what came is still being written out: the room under it is kept. */
    get writing() {
      return streaming || shown < source.length;
    },
    /** The text written so far: what the box shows. */
    get text() {
      return source.slice(0, shown);
    },
  };
  return view;
}

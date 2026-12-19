// Untrusted text as it must be read before somebody allows something (D0093): characters that hide or
// reorder text are written out, long runs of nothing say what they are, and what is out of sight is
// counted. No DOM and no network, so it is unit tested with bun.

// Control characters, the ones Unicode itself says are drawn as nothing (zero widths, joiners, fillers,
// variation selectors, tags), the ones that reorder a line, and the blank Braille cell: drawn as they
// are they could make a command read as another, or carry text nobody sees. Tabs and new lines stay.
const UNSEEN = String.raw`\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2800\ufff9-\ufffb\p{Default_Ignorable_Code_Point}`;
const HIDDEN = new RegExp(`[${UNSEEN}]|(?! )\\p{Zs}`, "gu");
/** The flags of England, Scotland and Wales, the only ordinary text made of tag characters. */
const TAG_FLAG = String.raw`\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}`;
const HIDDEN_IN_PROSE = new RegExp(`${TAG_FLAG}|[${UNSEEN}]`, "gu");

const written = (c) => `\\u{${c.codePointAt(0).toString(16)}}`;

/**
 * A command, a path, an address or a name with every character that can't be seen, or that only looks
 * like a space, written out: "\u{202e}". What is shown is what is there.
 */
export function visibleText(text) {
  return String(text).replace(HIDDEN, written);
}

const PICTURE = /\p{Extended_Pictographic}/u;
const JOINS_PICTURES = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f]/u;
/** Scripts whose letters change shape with a joiner or a non-joiner between them. */
const JOINING = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}]/u;
/** Scripts written without spaces, where a zero width space says where a word ends. */
const UNSPACED = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const MONGOLIAN = /\p{Script=Mongolian}/u;

/** Whether an unseen character is doing its ordinary work between the two beside it. */
function ordinary(c, before, after) {
  if (c === "\ufe0f" || c === "\ufe0e") return PICTURE.test(before) || (/[0-9#*]/.test(before) && after === "\u20e3");
  if (c === "\u200d" && JOINS_PICTURES.test(before) && PICTURE.test(after)) return true;
  if (c === "\u200d" || c === "\u200c") return JOINING.test(before);
  if (c === "\u200b") return UNSPACED.test(before) && UNSPACED.test(after);
  return /[\u180b-\u180d\u180f]/.test(c) && MONGOLIAN.test(before);
}

/**
 * Text people write (a reason, a question, a message, what a file gets) with its hidden characters
 * written out, except where they do their ordinary work: in an emoji, and between the letters of a
 * script that needs them.
 */
export function readableText(text) {
  const all = String(text).replace(/\r\n/g, "\n");
  return all.replace(HIDDEN_IN_PROSE, (c, at) => {
    if (c.length > 2) return c;
    // The whole code point before it, which may be two units.
    const before = /^[\udc00-\udfff]/.test(all[at - 1] ?? "") ? all.slice(at - 2, at) : (all[at - 1] ?? "");
    const next = all.codePointAt(at + c.length);
    return ordinary(c, before, next === undefined ? "" : String.fromCodePoint(next)) ? c : written(c);
  });
}

// ---------- long runs of nothing ----------

const EMPTY_MIN = 3;
/** Spaces in a row that are a distance, not an alignment; at a line's start code may be this deep. */
const SPACES = /(?<=\S)[^\S\n]{24,}|[^\S\n]{40,}/g;

/**
 * A text as its parts: strings to draw as they are, and { gap: "40 empty lines" } or { gap: "300
 * spaces" } for a run of nothing long enough to push what follows out of sight.
 */
export function textParts(text) {
  const parts = [];
  let held = "";
  const hold = (line) => {
    let from = 0;
    for (const run of line.matchAll(SPACES)) {
      held += line.slice(from, run.index);
      gap(`${run[0].length} ${/^\t+$/.test(run[0]) ? "tabs" : "spaces"}`);
      from = run.index + run[0].length;
    }
    held += line.slice(from);
  };
  const gap = (words) => {
    if (held) parts.push(held);
    held = "";
    parts.push({ gap: words });
  };
  const lines = String(text).split("\n");
  for (let i = 0; i < lines.length; ) {
    if (i) held += "\n";
    let end = i;
    while (end < lines.length && !/\S/.test(lines[end])) end++;
    // The last new line ends a line, it doesn't begin an empty one.
    const empty = end - i - (end === lines.length ? 1 : 0);
    if (empty >= EMPTY_MIN) {
      gap(`${empty} empty lines`);
      i = end;
    } else hold(lines[i++]);
  }
  if (held) parts.push(held);
  return parts;
}

/** What a scrolling box says under itself: "61 lines, 16 above, 29 below"; "" when all of it is in sight. */
export function moreText({ lines, above, below }) {
  if (!above && !below) return "";
  return [`${lines} ${lines === 1 ? "line" : "lines"}`, above ? `${above} above` : "", below ? `${below} below` : ""].filter(Boolean).join(", ");
}

/**
 * The same under a form of questions: "1 more question". `ends`: where each question ends in the box,
 * in order, `top` and `bottom`: the part in sight. The one being read that is cut says so itself.
 */
export function moreQuestions({ ends, top, bottom }) {
  const at = Math.max(0, ends.findIndex((end) => end > top + 1));
  const count = (n, where) => `${n} ${where} ${n === 1 ? "question" : "questions"}`;
  const after = ends.slice(at + 1).filter((end) => end > bottom + 1).length;
  if (after) return count(after, "more");
  if (ends[at] > bottom + 1) return "More of this question below";
  return at ? count(at, "earlier") : top > 1 ? "More of this question above" : "";
}

/** How much a folded text is: "212 lines", with its characters when a line of it is very long. */
export function sizeText(text) {
  const lines = String(text).replace(/\n$/, "").split("\n");
  const size = `${lines.length} ${lines.length === 1 ? "line" : "lines"}`;
  return lines.some((l) => l.length > 400) ? `${size}, ${text.length.toLocaleString("en")} characters` : size;
}

// ---------- drawn as markdown ----------

const said = (text) => text.replace(/[^\p{L}\p{N}]/gu, "");
const MARKERS = /^(?:\s*(?:>|[-*+]\s|\d{1,9}[.)](?=\s|$)))*\s*(?:\[[ xX]\]\s)?/;

/**
 * Whether markdown drawn as `drawn` (its textContent) still says every letter and number of `source`,
 * in order, but for list numbers, a task's x and a code block's language. Unsure is no.
 */
export function saysAll(source, drawn) {
  const shown = said(drawn);
  let at = 0;
  for (const line of String(source).split("\n")) {
    const fence = /^\s*(?:`{3,}|~{3,})/.test(line);
    const tries = [line, line.replace(fence ? /^\s*(?:`{3,}|~{3,})\s*[^\s`]*/ : MARKERS, "")].map(said);
    const words = tries.find((t) => shown.startsWith(t, at));
    if (words === undefined) return false;
    at += words.length;
  }
  return at === shown.length;
}

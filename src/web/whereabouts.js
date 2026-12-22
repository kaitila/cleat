// Which workspace a task typed in the pop-up is about (D0107): the row "↳ Switch to <workspace>" under
// the field. Told from the words alone, against the titles of each workspace's own sessions and the
// workspaces' names: no model, no request of its own. It only offers, so it stays quiet unless the
// words are plain. No DOM, so it is unit tested with bun (test/web/whereabouts.test.ts).
import { wordsOf } from "./continue.js";

/** How many of each workspace's sessions are learned from, the newest first. */
export const LEARN_MAX = 80;
/** How much more the words have to say another workspace than the chosen one (a sum of log ratios), and to go on saying it once offered. */
const PLAIN = 2.6;
const STILL = 1.5;
/** What one word has to say by itself to count as one of the two a match needs. */
const TELLING = 0.7;
/** The name in passing ("cleat's icon"), which still has to outweigh what the other workspaces say of that word. */
const NAMED = 3;
/** No one word decides by itself. */
const WORD_MAX = 3;
/** A word in a picture in the task says this much of what a typed one does (D0131). */
const PICTURE = 0.5;

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** "my-app", "my_app" and "my app" are one name. */
const namePattern = (name) => name.trim().split(/[\s_-]+/).filter(Boolean).map(escaped).join("[\\s_-]+");

/** How a text has a workspace's name: "told" as the place ("in cleat", "cleat: …"), "named" in passing, or null. */
export function naming(text, name) {
  const word = namePattern(name);
  if (!word) return null;
  const edge = "(?![\\p{L}\\p{N}_-])";
  if (new RegExp(`(?:^\\s*${word}\\s*:|^\\s*@?${word}\\s*[,–—]|(?<![\\p{L}\\p{N}])@${word}${edge}|(?<![\\p{L}\\p{N}])(?:in|on|for|to|into|inside)\\s+(?:the\\s+|my\\s+)?${word}(?:\\s+(?:repo|repository|project|workspace|folder|codebase))${edge}|(?<![\\p{L}\\p{N}])in\\s+${word}${edge})`, "iu").test(text)) return "told";
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${word}${edge}`, "iu").test(text) ? "named" : null;
}

/**
 * The workspace the task is plainly about when it isn't the chosen one: { name, told }, or null.
 * `workspaces`: the names that can be picked. `shown`: the one offered now, which stays while the
 * words still lean to it, so the row doesn't flicker.
 * D0131: `front`, the workspace whose folder the window the person was in shows (around.js), is as
 * good as two telling words, so it is offered unless the typed words say the chosen one; a picture
 * in the task (`picture`, its words, and `pictureText`) counts for less than typed words, its naming
 * a workspace as the name in passing.
 */
export function workspaceFor(text, sessions, { workspaces, workspace, shown = null, front = null, picture = new Set(), pictureText = "" } = {}) {
  if (workspaces.length < 2) return null;
  const named = new Map(workspaces.map((name) => [name, naming(text, name) ?? (pictureText && naming(pictureText, name) ? "named" : null)]));
  const told = workspaces.filter((name) => named.get(name) === "told");
  // Said outright, and only one is: nothing to weigh.
  if (told.length === 1) return told[0] === workspace ? null : { name: told[0], told: true };
  if (told.length > 1) return null;

  const typedSet = wordsOf(text);
  const typed = [...typedSet, ...[...picture].filter((w) => !typedSet.has(w))];
  const weightOf = (word) => (typedSet.has(word) ? 1 : PICTURE);
  const newest = [...sessions].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  const known = workspaces.map((name) => {
    const titles = newest.filter((s) => s.workspace === name).slice(0, LEARN_MAX).map((s) => wordsOf(s.title));
    return { name, rate: (word) => (titles.filter((t) => t.has(word)).length + 0.5) / (titles.length + 5), has: (word) => titles.some((t) => t.has(word)) };
  });
  const here = known.find((k) => k.name === workspace);
  /** How much the words say `there` rather than `from`, and how many of them say it. */
  const lean = (there, from) => {
    let sum = 0;
    let telling = 0;
    for (const word of typed) {
      if (!there.has(word) && !from.has(word)) continue;
      const by = weightOf(word) * Math.max(-WORD_MAX, Math.min(WORD_MAX, Math.log(there.rate(word) / from.rate(word))));
      sum += by;
      // A word of the picture tells as a typed one does: it only weighs less.
      if (by >= TELLING * weightOf(word)) telling += 1;
    }
    if (named.get(there.name)) {
      sum += NAMED;
      telling += 1;
    }
    if (named.get(from.name)) sum -= NAMED;
    if (front === there.name) {
      sum += PLAIN;
      telling += 2;
    }
    if (front === from.name) sum -= PLAIN;
    return { sum, telling };
  };
  const others = known.filter((k) => k.name !== workspace);
  const best = others.find((k) => others.every((o) => o === k || lean(k, o).sum > 1));
  if (!best || !here) return null;
  const { sum, telling } = lean(best, here);
  return telling >= 2 && sum >= (best.name === shown ? STILL : PLAIN) ? { name: best.name, told: false } : null;
}

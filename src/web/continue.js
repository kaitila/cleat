// Which session a task typed in the pop-up goes on with (D0096): the row "↳ Continue <session>" under
// the field. Worked out here from the words alone, as they are typed: no model, no request of its own.
// It only offers, and a wrong offer is worse than none, so a match has to be plain. No DOM, so it is
// unit tested with bun (test/web/continue.test.ts).
import { replyable } from "./snip-target.js";

/** How many of a workspace's sessions are looked at, the newest first. */
export const CONTINUE_MAX = 20;
/** Only this much of a task is read: what it is about is said first. */
const TEXT_MAX = 2000;
/** The best match has to be this much better than the next one, or it could be either. */
const CLEAR = 1.3;
/** A word of what came of a session says less about it than one of its title. */
const OUTCOME = 0.4;

/** Words that say nothing of what a task is about, and the verbs that begin most tasks. */
const COMMON = new Set(
  ("a about add after all also an and any app are as at be because been but by can change check code could create do does doing done don each error file files first fix for from get give go good had has have he her here his how i if in into is it its just last let like line make maybe me more my need new no not now of off ok on one only open or other our out over page please put remove run same see session set she should show so some something still task test tests than that the their them then there these they thing things this those through to too try up update use using very want was we were what when where which while who why will with work would write yes you your").split(" "),
);

/** How a task begins that goes on from something. */
const GOES_ON = /^\s*(?:also|and|then|now|next|instead|actually|again|still|continue|carry on|keep going|one more|another)\b/i;

/** A word without its plural or possessive: "installer's" and "installers" are "installer". */
function stem(word) {
  const bare = word.replace(/['’]s?$/, "");
  return bare.length > 4 && /[^s]s$/.test(bare) ? bare.slice(0, -1) : bare;
}

/** The telling words of a text, each once. */
export function wordsOf(text) {
  const found = String(text ?? "").slice(0, TEXT_MAX).toLowerCase().match(/[\p{L}\p{N}]+(?:['’]s)?/gu) ?? [];
  return new Set(found.map(stem).filter((w) => w.length > 2 && !COMMON.has(w) && !/^\d+$/.test(w)));
}

/** The sessions a task in this workspace can go on with: not archived and not at work, newest activity first. */
export function continuable(sessions, workspace) {
  return replyable(sessions)
    .filter((s) => s.workspace === workspace && (s.status === "idle" || s.status === "error"))
    .slice(0, CONTINUE_MAX);
}

/**
 * The session the task plainly goes on with, or null. It is when a word of its title is in the task
 * and either a second word of its title or of what came of it is too, or the task begins as one that
 * goes on ("Also …"). Words many sessions share count for less, and two that match alike are no match.
 * `outcome(id)`: what came of a session, "" while not known. `shown`: the id offered now, which stays
 * while a word of its title is there and no other is plainly meant, so the row doesn't flicker.
 */
export function sessionFor(text, sessions, { workspace, outcome = () => "", shown = null } = {}) {
  const typed = wordsOf(text);
  if (typed.size === 0) return null;
  const all = continuable(sessions, workspace).map((session) => ({ session, title: wordsOf(session.title), came: wordsOf(outcome(session.id)) }));
  const shared = (word) => all.filter((s) => s.title.has(word) || s.came.has(word)).length;
  const goesOn = GOES_ON.test(text);
  const scored = all.map(({ session, title, came }) => {
    let score = 0;
    let inTitle = 0;
    let words = 0;
    for (const word of typed) {
      const named = title.has(word);
      if (!named && !came.has(word)) continue;
      words += 1;
      if (named) inTitle += 1;
      score += (named ? 1 : OUTCOME) * Math.log(1 + all.length / shared(word));
    }
    return { session, score, inTitle, plain: inTitle > 0 && (words > 1 || goesOn) };
  });
  scored.sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  if (best?.plain && best.score >= (next?.score ?? 0) * CLEAR) return best.session;
  return scored.find((s) => s.session.id === shown && s.inTitle > 0)?.session ?? null;
}

/** The body of POST /api/sessions/:id/messages for a task that goes on with a session. */
export function continueBody(prompt, images = [], force = false) {
  return { prompt, ...(images.length ? { images } : {}), ...(force ? { force: true } : {}) };
}

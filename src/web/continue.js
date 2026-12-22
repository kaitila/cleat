// Which session a task typed in the pop-up goes on with (D0099): the row "↳ Continue <session>" under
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

const restful = (s) => s.status === "idle" || s.status === "error";

/** The sessions a task in this workspace can go on with: not archived and not at work, newest activity first. */
export function continuable(sessions, workspace) {
  return replyable(sessions)
    .filter((s) => s.workspace === workspace && restful(s))
    .slice(0, CONTINUE_MAX);
}

/** Those of the other workspaces (D0133), newest activity first, as many all told. */
export function elsewhere(sessions, workspace) {
  return replyable(sessions)
    .filter((s) => s.workspace !== workspace && restful(s))
    .slice(0, CONTINUE_MAX);
}

/** A word seen in a picture in the task, or in the window the person was in, says less than one typed (D0131). */
const PICTURE = 0.7;
const FRONT = 0.5;
/**
 * The picture alone is plain with this many words of a session's title in it, or (a picture of what
 * came of a session: its own draft, its own error) this many of its words in the title or what came of
 * it; and only when the session is this much more likely than the next. Measured on the owner's own
 * pictures (D0132).
 */
const PICTURE_TITLE = 3;
const ECHO = 12;
const PICTURE_CLEAR = 1.6;
/** A session at work this long ago (ms) or less is fresh: a task that goes on ("Also …") with nothing else to tell is about the one fresh session. */
export const FRESH_MS = 15 * 60_000;
/** How much more a session counts that was at work just now, fading over this long (ms); and the one the dock was last left on. */
const NOW_BONUS = 0.5;
const NOW_FADE_MS = 30 * 60_000;
const LAST_BONUS = 0.25;
/** A session at work this long ago (ms) or less goes on with one word of its title (D0133). */
const WORD_FRESH_MS = 30 * 60_000;
/** Another workspace's session counts for this much, and needs this many words of its title typed, or a picture of what came of it (D0133). */
const AWAY = 0.7;
const AWAY_TITLE = 2;
/** Nothing seen besides the typed words. */
const UNSEEN = { picture: new Set(), front: new Set() };

/**
 * The session the task plainly goes on with, or null. It is when a word of its title is in the task
 * and either a second word of its title or of what came of it is too, or the task begins as one that
 * goes on ("Also …"), or the session was at work in the last half hour. Words many sessions share count
 * for less, and two that match alike are no match.
 * `outcome(id)`: what came of a session, "" while not known. `shown`: the id offered now, which stays
 * while a word of its title is there and no other is plainly meant, so the row doesn't flicker.
 *
 * Besides the typed words (D0131): `seen.picture`, the words of what a picture in the task shows, and
 * `seen.front`, those of the window the person was in, count for less; two words of a session's title in
 * the picture are a plain match by themselves, and a task that goes on is plainly about a session whose
 * title the picture or the window has. `now` and `last` (the session the dock was last left on) favour
 * the session at work just now; a task that goes on with no word that tells is about the one fresh session.
 *
 * When none of this workspace's is plainly meant, a session of another workspace may be (D0133): only
 * with two words of its title typed, or a picture of what came of it, and it counts for less.
 */
export function sessionFor(text, sessions, { workspace, outcome = () => "", shown = null, seen = UNSEEN, now = null, last = null } = {}) {
  const typed = wordsOf(text);
  // A picture alone can be plain enough (a snip, before anything is typed); a window alone never is.
  if (typed.size === 0 && !seen.picture?.size) return null;
  /** Each word once, at the weight of where it was found first: typed, the picture, the window. */
  const heard = new Map();
  for (const word of typed) heard.set(word, { weight: 1, from: "typed" });
  for (const word of seen.picture ?? []) if (!heard.has(word)) heard.set(word, { weight: PICTURE, from: "picture" });
  for (const word of seen.front ?? []) if (!heard.has(word)) heard.set(word, { weight: FRONT, from: "front" });
  const goesOn = GOES_ON.test(text);
  const ageOf = (session) => (now === null || !session.updatedAt ? Infinity : Math.max(0, now - Date.parse(session.updatedAt)));

  /** Each session of `pool` scored against what was heard; the words' worth is told from the pool. */
  function score(pool) {
    const all = pool.map((session) => ({ session, away: session.workspace !== workspace, title: wordsOf(session.title), came: wordsOf(outcome(session.id)) }));
    const shared = (word) => all.filter((s) => s.title.has(word) || s.came.has(word)).length;
    return all
      .map(({ session, away, title, came }) => {
        let score = 0;
        /** Words found, by where they came from: the window's never make a match plain by themselves. */
        const found = { typed: 0, picture: 0, front: 0 };
        const inTitle = { typed: 0, picture: 0, front: 0 };
        for (const [word, { weight, from }] of heard) {
          const named = title.has(word);
          if (!named && !came.has(word)) continue;
          found[from] += 1;
          if (named) inTitle[from] += 1;
          score += weight * (named ? 1 : OUTCOME) * Math.log(1 + all.length / shared(word));
        }
        const age = ageOf(session);
        score *= (1 + (Number.isFinite(age) ? NOW_BONUS * Math.exp(-age / NOW_FADE_MS) : 0) + (session.id === last ? LAST_BONUS : 0)) * (away ? AWAY : 1);
        const told = found.typed + found.picture;
        const byWords = away
          ? inTitle.typed >= AWAY_TITLE
          : (inTitle.typed > 0 && (told > 1 || goesOn || (typed.size > 1 && age <= WORD_FRESH_MS))) || (goesOn && inTitle.picture + inTitle.front > 0 && told + found.front > 1);
        const byPicture = inTitle.picture >= PICTURE_TITLE || found.picture >= ECHO;
        return { session, away, score, typedTitle: inTitle.typed, plain: byWords || byPicture, clear: found.picture > 0 ? PICTURE_CLEAR : CLEAR };
      })
      .sort((a, b) => b.score - a.score);
  }
  const plainOf = ([best, next]) => (best?.plain && best.score >= (next?.score ?? 0) * best.clear ? best : null);

  const scored = score(continuable(sessions, workspace));
  const best = plainOf(scored);
  if (best) return best.session;
  // Held while a typed word of its title is there: a picture never leaves the task, so it can't hold it.
  const kept = scored.find((s) => s.session.id === shown && (s.typedTitle > 0 || s.plain))?.session;
  if (kept) return kept;
  // "Also make it blue", just after a session ended: the one fresh session, while no word says another.
  if (goesOn) {
    const fresh = scored.filter((s) => ageOf(s.session) <= FRESH_MS);
    const one = fresh.length === 1 ? fresh[0] : fresh.find((s) => s.session.id === last);
    if (one && !scored.some((s) => s !== one && s.score > 0)) return one.session;
  }
  // Nothing here: another workspace's, plainly, against all of them and this one's too.
  const everywhere = score([...continuable(sessions, workspace), ...elsewhere(sessions, workspace)]);
  const away = plainOf(everywhere);
  if (away?.away) return away.session;
  return everywhere.find((s) => s.away && s.session.id === shown && s.typedTitle >= AWAY_TITLE)?.session ?? null;
}

/** The body of POST /api/sessions/:id/messages for a task that goes on with a session. */
export function continueBody(prompt, images = [], force = false) {
  return { prompt, ...(images.length ? { images } : {}), ...(force ? { force: true } : {}) };
}

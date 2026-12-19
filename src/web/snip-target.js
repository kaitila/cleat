// Where the snip's task goes (D0072), without the DOM: a new task in a workspace (the default), or a
// reply to a session that exists. src/web/snip.js draws it; test/web/snip-target.test.ts checks it.
import { byActivity, elsewhereHint } from "./chat-format.js";

/** The sessions a snip can reply to: the unarchived ones, newest activity first. */
export function replyable(sessions) {
  return byActivity([...sessions].filter((s) => s && typeof s.id === "string" && s.archived !== true));
}

/**
 * The session the switch offers first: the one the dock was last left on (`remembered`, its
 * localStorage), while it can be replied to; else the newest. Null when there is none.
 */
export function offeredSession(sessions, remembered) {
  const list = replyable(sessions);
  return (list.find((s) => s.id === remembered) ?? list[0])?.id ?? null;
}

/**
 * The picker's rows: the offered session first, then the rest newest first, narrowed by the find
 * (every word in the title or the workspace, any case), as the dock's switch narrows.
 */
export function pickerRows(sessions, { query = "", first = null } = {}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const list = replyable(sessions).filter((s) => {
    const hay = `${s.title ?? ""} ${s.workspace ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  const at = list.findIndex((s) => s.id === first);
  if (at > 0) list.unshift(...list.splice(at, 1));
  return list;
}

/** The row Up or Down moves the highlight to, going round; the first when nothing is highlighted. */
export function stepRow(rows, current, step) {
  if (rows.length === 0) return null;
  const at = rows.findIndex((s) => s.id === current);
  if (at < 0) return rows[0].id;
  return rows[(at + step + rows.length) % rows.length].id;
}

/** A session's title as the chip shows it, never empty. */
export function sessionTitle(session) {
  const title = typeof session?.title === "string" ? session.title.trim() : "";
  return title || "untitled session";
}

/** The target in words, for the chip's tooltip and the box's label: "New task in web", "Reply to Fix the button". */
export function targetText(target, workspace) {
  if (target?.kind === "reply") return `Reply to ${sessionTitle(target.session)}`;
  return workspace ? `New task in ${workspace}` : "New task";
}

/** The body of POST /api/sessions/:id/messages for a snip: the task and the picture, and force once the person said send anyway. */
export function replyBody(prompt, imagePath, force = false) {
  return force ? { prompt, imagePath, force: true } : { prompt, imagePath };
}

/**
 * What the box says when a reply was refused: the runner's words (`text`), and `anyway` when the
 * refusal is a 409 for a session open in a terminal or at work in the background, which the person may override (force).
 */
export function replyRefusal(status, text) {
  const elsewhere = elsewhereHint(status, text);
  return elsewhere ? { text: elsewhere, anyway: true } : { text, anyway: false };
}

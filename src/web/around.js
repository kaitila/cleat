// What is around a task besides its words (D0131): the window the person was in when the pop-up
// opened, the other windows on screen, and what a picture in the task shows. The shell sends the
// window titles (cleatPopup.seen()); the runner reads a picture (POST /api/images/read). They stay
// in the page: only the guess at where the task goes (continue.js, whereabouts.js) uses them. No DOM,
// so it is unit tested with bun (test/web/around.test.ts).
import { wordsOf } from "./continue.js";

/** At most this many windows are looked at, the front one first; and this much of a title. */
export const WINDOWS_MAX = 12;
const TITLE_MAX = 300;

/** What the browser or editor adds to every title of its windows: it tells nothing of what is in them. */
const APP_TAIL = /\s+[-–—|·]\s+(?:google chrome|chrome|chromium|safari|firefox|mozilla firefox|microsoft edge|edge|arc|brave|visual studio code|code|cursor|zed|windsurf|iterm2?|terminal|warp|ghostty|wezterm|alacritty|kitty|windows terminal|finder|slack|notion|figma|xcode)\s*$/i;

/** A title without its app's name at the end. */
export function bareTitle(title) {
  let bare = String(title ?? "").slice(0, TITLE_MAX);
  for (let i = 0; i < 2 && APP_TAIL.test(bare); i += 1) bare = bare.replace(APP_TAIL, "");
  return bare.trim();
}

/**
 * The shell's answer, as the matchers take it: `front`, the title of the window the person was in;
 * `around`, the other windows' titles; `picture`, what the pictures in the task show.
 * Anything the shell couldn't see is empty.
 */
export function seenOf(windows, pictures = []) {
  const titles = (Array.isArray(windows) ? windows : []).filter((t) => typeof t === "string" && t.trim()).slice(0, WINDOWS_MAX).map(bareTitle);
  const pictureText = pictures.filter((p) => typeof p === "string").join(" ");
  return {
    front: wordsOf(titles[0] ?? ""),
    frontText: titles[0] ?? "",
    aroundText: titles.slice(1).join("\n"),
    picture: wordsOf(pictureText),
    pictureText,
  };
}

/** Nothing seen. */
export const NOTHING_SEEN = seenOf([]);

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where a home folder ends in a path: "/Users/me" or "/home/me". */
const HOME = /^(?:\/Users|\/home)\/[^/]+/;
const ends = "(?![\\p{L}\\p{N}_-])";

/** The paths of a workspace that a title may hold: its own, and from the home folder ("~/projects/cleat"). */
function pathsOf(path) {
  const tail = path.replace(/[\\/]+$/, "");
  const home = tail.match(HOME)?.[0];
  return [tail, ...(home && tail.length > home.length ? [`~${tail.slice(home.length)}`] : [])].filter((p) => p.length > 1);
}

/** How long a path of the workspace's the title holds, 0 for none. */
function pathIn(title, path) {
  return Math.max(0, ...pathsOf(path).filter((p) => new RegExp(`${escaped(p)}${ends}`, "iu").test(title)).map((p) => p.length));
}

/** Whether the title has the workspace's folder name (or its name) as a word of its own, long enough not to be an everyday word. */
function nameIn(title, { name, path = "" }) {
  const folder = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || name;
  return [...new Set([folder, name])].some((word) => word.length >= 5 && new RegExp(`(?<![\\p{L}\\p{N}_.-])${escaped(word)}${ends}`, "iu").test(title));
}

/**
 * Whether a window's title names a workspace's folder: its path, its path from the home folder
 * ("~/projects/cleat"), or its folder's name as a word of its own when it is long enough not to be
 * an everyday word ("cleat", not "web").
 */
export function showsFolder(title, workspace) {
  if (!title) return false;
  return pathIn(title, workspace.path ?? "") > 0 || nameIn(title, workspace);
}

/**
 * The one workspace the front window is in, or null when it shows none or more than one. A path
 * decides over a name, the longest over a folder that holds it; a workspace that holds another is
 * never told by its name alone.
 */
export function frontWorkspace(seen, workspaces) {
  const title = seen.frontText;
  if (!title) return null;
  const byPath = workspaces.map((w) => ({ w, at: pathIn(title, w.path ?? "") })).filter((m) => m.at > 0).sort((a, b) => b.at - a.at);
  if (byPath.length > 0) return byPath.length === 1 || byPath[0].at > byPath[1].at ? byPath[0].w.name : null;
  const holds = (w) => Boolean(w.path) && workspaces.some((o) => o !== w && o.path && o.path.startsWith(`${w.path.replace(/[\\/]+$/, "")}/`));
  const named = workspaces.filter((w) => !holds(w) && nameIn(title, w));
  return named.length === 1 ? named[0].name : null;
}

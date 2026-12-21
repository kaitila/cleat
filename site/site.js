// The landing page: the walk through its rooms (gallery.js has the light, brand/scroll.js the weight), the
// install lines' Copy buttons, and the living mark (mark.css), which dives once as the page opens and then
// rests, and dives again now and then, when pointed at, and when the line is copied. Between dives it leans
// toward the pointer (lean.js).
import { heavy } from "./brand/scroll.js";
import { FEEL, light } from "./gallery.js";
import { lean } from "./lean.js";

// ---------- the rooms ----------
const root = document.documentElement;
const rooms = /** @type {HTMLElement[]} */ ([...document.querySelectorAll(".room")]);
const rail = /** @type {HTMLElement} */ (document.querySelector(".rail"));
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const upright = matchMedia("(max-aspect-ratio: 1/1)");
const touch = matchMedia("(hover: none), (pointer: coarse)");
/** Too short for a room's words: a room is taller than the window then, and the browser scrolls it. */
const short = () => rooms.some((r) => r.offsetHeight > innerHeight + 1);
/** The browser scrolls, not us. */
let native = true;
let where = 0;
/** Someone has gone on from the first room: it needn't ask any more. */
let walked = false;

function modes() {
  const tall = short();
  // A finger takes a tall room to its end before the next (scroll.js); a wheel there is the browser's.
  native = calm.matches || (tall && !touch.matches);
  root.classList.toggle("lit", !calm.matches);
  root.classList.toggle("heavy", !native);
  root.classList.toggle("touched", !native && touch.matches);
}
modes();
for (const m of [calm, upright, touch]) m.addEventListener("change", modes);

const { to } = heavy({
  pages: rooms,
  links: [...rail.querySelectorAll("a")],
  native: () => native,
  phone: () => touch.matches && upright.matches,
  calm,
  feel: FEEL,
  fit: modes,
  show(now) {
    where = now.where;
    if (where) walked = true;
    root.style.setProperty("--slip", `${now.slip.toFixed(2)}px`);
    rail.style.setProperty("--depth", String(now.at / (rooms.length - 1)));
    for (const [i, room] of rooms.entries()) {
      const l = light(i, now.at, rooms.length);
      for (const [name, value] of [["--d", l.d], ["--wall-in", l.wall], ["--work-in", l.work], ["--words-in", l.words]]) room.style.setProperty(String(name), Number(value).toFixed(4));
      room.classList.toggle("away", i !== where);
      // The neighbours stay ready; the rest cost nothing.
      room.querySelector(".work")?.classList.toggle("far", Math.abs(i - now.at) > 1.5);
    }
  },
});
const next = /** @type {HTMLElement} */ (document.querySelector(".next"));
next.addEventListener("click", (e) => (e.preventDefault(), to(1)));
/** The lead beside "Scroll" sinks once more. */
function ask() {
  if (!walked) for (const a of next.getAnimations({ subtree: true })) (a.currentTime = 0), a.play();
}
// Decoded before they are walked up to, so none arrives late.
addEventListener("load", () => {
  for (const img of document.images) img.decode().catch(() => {});
});

// ---------- the mark ----------
const mark = document.getElementById("mark");
/** The liquid edge cut to about one device pixel at the size the mark is drawn, as ledge.js does in the app: steeper stair-steps, softer blurs. */
function sharpen() {
  const cut = mark?.querySelector("feColorMatrix");
  if (!cut) return;
  const slope = Math.min(30, Math.max(2, mark.getBoundingClientRect().width * devicePixelRatio * 0.0836));
  cut.setAttribute("values", `1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 ${slope.toFixed(2)} ${(0.5 - 0.483 * slope).toFixed(3)}`);
}
sharpen();
addEventListener("resize", sharpen);
/** One dive from the start, unless one is under way. Reduced motion has no animations, so nothing moves. */
function dive() {
  if (diving()) return;
  for (const a of mark?.getAnimations({ subtree: true }) ?? []) {
    a.currentTime = 0;
    a.play();
  }
  wake();
}
/** The dive itself is the first 55% of its keyframes; then it is at rest. */
const diving = () => (mark?.getAnimations({ subtree: true }) ?? []).some((a) => a.playState === "running" && Number(a.currentTime) < 2900);
const wake = lean(mark, document.querySelector(".art"), diving);
mark?.addEventListener("pointerenter", dive);
setInterval(() => {
  if (document.hidden || where) return;
  dive();
  ask();
}, 14000);

// ---------- the install lines ----------
for (const install of document.querySelectorAll(".install")) {
  const copy = /** @type {HTMLElement} */ (install.querySelector(".copy"));
  const line = install.querySelector(".install-line");
  let timer = 0;
  copy.addEventListener("click", async () => {
    let done = false;
    try {
      await navigator.clipboard.writeText(line?.textContent ?? "");
      done = true;
    } catch {
      // No clipboard API (an insecure context, an old browser): select the line to copy by hand.
      const range = document.createRange();
      if (line) range.selectNodeContents(line);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
    }
    if (done && !where) dive();
    copy.textContent = done ? "Copied" : "Selected";
    clearTimeout(timer);
    timer = setTimeout(() => (copy.textContent = "Copy"), 2000);
  });
}

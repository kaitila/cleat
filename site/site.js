// The landing page: the install line's Copy button, and the living mark (mark.css), which dives once as
// the page opens and then rests, and dives again now and then, when pointed at, and when the line is copied.
// Between dives it leans toward the pointer (lean.js).
import { lean } from "./lean.js";

const mark = document.getElementById("mark");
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
setInterval(() => document.hidden || dive(), 14000);

const copy = document.getElementById("copy");
const line = document.getElementById("install-line");
copy?.addEventListener("click", async () => {
  const text = line?.textContent ?? "";
  let done = false;
  try {
    await navigator.clipboard.writeText(text);
    done = true;
  } catch {
    // No clipboard API (an insecure context, an old browser): select the line to copy by hand.
    const range = document.createRange();
    if (line) range.selectNodeContents(line);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
  }
  if (done) dive();
  copy.textContent = done ? "Copied" : "Selected";
  clearTimeout(Number(copy.dataset.timer));
  copy.dataset.timer = String(setTimeout(() => (copy.textContent = "Copy"), 2000));
});

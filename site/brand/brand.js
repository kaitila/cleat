// The brand page (D0092): it scrolls like something heavy and lands on whole slides (scroll.js, with its
// motion in glide.js), and only what is on screen plays. fit.js has set the scale.
import { heavy } from "./scroll.js";

const phone = matchMedia("(max-width: 600px), (max-width: 900px) and (orientation: portrait)");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const touch = matchMedia("(hover: none), (pointer: coarse)");
const pages = /** @type {HTMLElement[]} */ ([...document.querySelectorAll(".page")]);
const rail = /** @type {HTMLElement} */ (document.querySelector(".rail"));
/** The browser scrolls, not us: reduced motion, and a phone's layout under a mouse, whose slides are taller than the window. */
const native = () => calm.matches || (phone.matches && !touch.matches);

/** A slide starts as it lands (on a phone, once a third of it or of the window shows) and holds still once gone. */
function show({ at, goal, moving }) {
  const nears = phone.matches || native() ? 0.33 : 0.88;
  for (const [i, p] of pages.entries()) {
    const box = p.getBoundingClientRect();
    const seen = Math.min(innerHeight, box.bottom) - Math.max(0, box.top);
    if (seen <= 0.5) p.classList.add("off");
    else if (seen / Math.min(innerHeight, box.height) >= nears && (!moving || i === goal)) p.classList.remove("off");
  }
  rail.style.setProperty("--depth", String(at / (pages.length - 1)));
}
for (const p of pages) p.classList.add("off");
heavy({ pages, links: [...rail.querySelectorAll("li a")], native, phone: () => phone.matches, calm, fit, show });

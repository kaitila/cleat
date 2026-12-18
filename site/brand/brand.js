// The brand page (D0092). The slides are drawn at 1920 (780 on a phone, phone.css) and scaled to the
// window: --k, set here before the first paint. A slide plays only while it is on screen. Left and
// Right step through them; Up, Down, Space and the wheel stay the browser's own.
(() => {
  const root = document.documentElement;
  const phone = matchMedia("(max-width: 600px), (max-width: 900px) and (orientation: portrait)");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const fit = () => root.style.setProperty("--k", String(root.clientWidth / (phone.matches ? 780 : 1920)));
  fit();

  document.addEventListener("DOMContentLoaded", () => {
    const roll = /** @type {HTMLElement} */ (document.querySelector(".roll"));
    const slides = /** @type {HTMLElement[]} */ ([...roll.querySelectorAll(":scope > .s")]);
    const rail = /** @type {HTMLElement} */ (document.querySelector(".rail"));
    const links = [...rail.querySelectorAll("li a")];
    const middle = () => innerHeight / 2;
    /** The slide across the middle of the window, and how far down it the middle is. */
    const here = () => {
      let at = 0;
      for (const [i, s] of slides.entries()) if (s.getBoundingClientRect().top <= middle()) at = i;
      const box = slides[at].getBoundingClientRect();
      return { at, part: Math.min(1, Math.max(0, (middle() - box.top) / box.height)) };
    };

    // ---------- the rail ----------
    let where = here();
    let asked = 0;
    const mark = () => {
      asked = 0;
      where = here();
      rail.style.setProperty("--depth", String(Math.min(1, scrollY / Math.max(1, root.scrollHeight - innerHeight))));
      for (const [i, a] of links.entries()) i === where.at ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current");
    };
    mark();
    addEventListener("scroll", () => (asked ||= requestAnimationFrame(mark)), { passive: true });

    /** Brings a slide to the middle of the window, or its top to the top when it is taller: several hang from it. */
    const go = (i) => {
      const s = slides[Math.min(slides.length - 1, Math.max(0, i))];
      const box = s.getBoundingClientRect();
      const spare = innerHeight - box.height;
      scrollTo({ top: scrollY + box.top - Math.max(0, spare / 2), behavior: still.matches ? "auto" : "smooth" });
      history.replaceState(null, "", `#${s.id}`);
    };
    for (const [i, a] of links.entries()) a.addEventListener("click", (e) => (e.preventDefault(), go(i)));
    let aim = -1;
    let settle = 0;
    addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
      e.preventDefault();
      // Pressed again before the page has arrived, it goes on from where it was heading.
      const from = aim < 0 ? where.at : aim;
      aim = Math.min(slides.length - 1, Math.max(0, from + (e.key === "ArrowRight" ? 1 : -1)));
      clearTimeout(settle);
      settle = setTimeout(() => (aim = -1), 700);
      go(aim);
    });

    // ---------- the size ----------
    // A new width gives every slide a new height: stay at the same place in the same slide.
    let width = root.clientWidth;
    new ResizeObserver(() => {
      if (root.clientWidth === width) return;
      width = root.clientWidth;
      const { at, part } = where;
      fit();
      const box = slides[at].getBoundingClientRect();
      if (scrollY > 0) scrollTo({ top: scrollY + box.top + part * box.height - middle(), behavior: "instant" });
    }).observe(root);

    // ---------- only what is on screen plays ----------
    // It starts once a third of it (or of the window) shows, so its beginning is seen, and holds still once gone.
    const seen = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const share = Math.max(e.intersectionRatio, e.intersectionRect.height / (e.rootBounds?.height || innerHeight));
          if (!e.isIntersecting) e.target.classList.add("off");
          else if (share >= 0.33) e.target.classList.remove("off");
        }
      },
      { threshold: [0, 0.1, 0.2, 0.33, 0.5] },
    );
    for (const s of slides) {
      s.classList.add("off");
      seen.observe(s);
    }
  });
})();

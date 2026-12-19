// The contrast of what a page really shows, measured in the browser: every visible text (and a field's
// placeholder) against the ground composited under it, its own and its parents' opacity counted in, as
// glass.ts does for the tokens. Used by welcome-ui.ts and settings-ui.ts. What is inert or disabled is
// left out, as WCAG does.

export interface Seen { text: string; ratio: number; size: number }

/** Runs in the page: the texts under `root`, the faintest first. */
export function pageContrast(root: string): Seen[] {
  type C = [number, number, number, number];
  const ctx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
  const read = (css: string): C => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return [r!, g!, b!, a! / 255];
  };
  const over = (t: C, u: C): C => [0, 1, 2].map((i) => t[i]! * t[3] + u[i]! * (1 - t[3])).concat(1) as C;
  const lum = (c: C) => {
    const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  /** The colour at an element, drawn from the page's root down, each group's opacity over what is under it. */
  const at = (el: Element, ink: string | null): C => {
    const chain: Element[] = [];
    for (let e: Element | null = el; e; e = e.parentElement) chain.unshift(e);
    const draw = (i: number, under: C): C => {
      const style = getComputedStyle(chain[i]!);
      let c = over(read(style.backgroundColor), under);
      // The island's sheet (dock.css, .surface::before) lies on its black from under the notch's strip down.
      if (chain[i]!.matches(".surface")) {
        const sheet = getComputedStyle(chain[i]!, "::before");
        const top = chain[i]!.getBoundingClientRect().top + parseFloat(sheet.top);
        const box = el.getBoundingClientRect();
        if (box.top + box.height / 2 >= top) {
          const [r, g, b, a] = read(sheet.backgroundColor);
          c = over([r, g, b, a * Number(sheet.opacity)], c);
        }
      }
      if (i + 1 < chain.length) c = draw(i + 1, c);
      else if (ink !== null) c = over(read(ink), c);
      const o = Number(style.opacity);
      return [0, 1, 2].map((k) => c[k]! * o + under[k]! * (1 - o)).concat(1) as C;
    };
    return draw(0, [255, 255, 255, 1]);
  };
  const out: Seen[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(`${root} *`)) {
    const field = el instanceof HTMLInputElement && el.placeholder && !el.value;
    const text = field ? el.placeholder : [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent!.trim()).join(" ").trim();
    if (!text || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest("[inert], :disabled, .leaving, option")) continue;
    const ink = getComputedStyle(el, field ? "::placeholder" : null).color;
    const [a, b] = [lum(at(el, ink)), lum(at(el, null))].sort((x, y) => y - x);
    out.push({ text: text.slice(0, 40), ratio: Math.round(((a! + 0.05) / (b! + 0.05)) * 100) / 100, size: parseFloat(getComputedStyle(el).fontSize) });
  }
  return out.sort((x, y) => x.ratio - y.ratio);
}

// What text actually sits on (D0093): translucent tokens composited over the ground
// under them, so a contrast is checked on the colour a reader sees. design.test.ts and theme.test.ts
// use it for every scheme and forced theme. (The file's name is older than the look, D0093.)

/** An sRGB colour with its alpha, channels 0..255, alpha 0..1. */
export interface Rgba { r: number; g: number; b: number; a: number }

/** `#rrggbb` or `rgb(r g b / a)`, the two ways base.css writes a colour. */
export function parse(value: string): Rgba {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
  if (hex) return { r: parseInt(hex[1]!, 16), g: parseInt(hex[2]!, 16), b: parseInt(hex[3]!, 16), a: 1 };
  const rgb = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*(?:\/\s*([\d.]+))?\s*\)$/.exec(value);
  if (rgb) return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: rgb[4] === undefined ? 1 : Number(rgb[4]) };
  throw new Error(`not a colour base.css writes: ${value}`);
}

/** `top` drawn over the opaque `under`. */
export function over(top: Rgba, under: Rgba): Rgba {
  const mix = (t: number, u: number) => t * top.a + u * (1 - top.a);
  return { r: mix(top.r, under.r), g: mix(top.g, under.g), b: mix(top.b, under.b), a: 1 };
}

/** WCAG relative luminance of an opaque colour. */
export function luminance(c: Rgba): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

export function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** The grounds a scheme's text can sit on, by name, each as every colour it can be. */
export type Grounds = Record<string, Rgba[]>;

/**
 * Every ground of a scheme, from its tokens:
 * - backdrop: the window's ground, a sheet; glass and float: a panel's and a floating thing's;
 * - paper: what a sheet lies on; second: the quiet step beside one;
 * - notch, in a dark scheme: a Mac's notch, the black the always dark dock is drawn in out of one (D0035);
 * - surface, sunken, hover, selected: each over a sheet, a panel, what floats and the notch.
 */
export function grounds(t: Map<string, string>): Grounds {
  const tok = (name: string) => {
    const v = t.get(`--${name}`);
    if (!v) throw new Error(`no --${name}`);
    return parse(v);
  };
  const notch = luminance(tok("bg")) < 0.2 ? [tok("notch")] : [];
  const sheets = [tok("bg"), tok("glass"), tok("glass-float"), ...notch];
  const on = (name: string) => sheets.map((c) => over(tok(name), c));
  return { backdrop: [tok("bg")], glass: [tok("glass")], float: [tok("glass-float"), ...notch], paper: [tok("paper")], second: [tok("second")], surface: on("surface"), sunken: on("sunken"), hover: on("hover"), selected: on("selected") };
}

/** The lowest contrast of the colour token `fg` (drawn over each ground if translucent) on `ground`. */
export function worst(t: Map<string, string>, g: Grounds, fg: string, ground: string): number {
  const colour = parse(t.get(`--${fg}`)!);
  return Math.min(...g[ground]!.map((c) => contrast(over(colour, c), c)));
}

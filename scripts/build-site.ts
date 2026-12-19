// Builds the landing page: `bun scripts/build-site.ts [out]` writes dist-site/ (or `out`).
// It copies site/ (the pages, their stylesheets, scripts and pictures; the brand page is site/brand/, D0092)
// and, beside them, the app's own design system: src/web/base.css (every token the page uses) and
// the fonts it names, with their licences, and the app's mark (src/web/mark.svg, the favicon). The page then asks no other host for anything, and
// its links are relative, so it works from any folder (/cleat/ on GitHub Pages).
// fonts.css is base.css's font faces alone, for the brand page, whose slides are drawn without base.css.
// The error page (site/error/, D0089) is copied once per code, as error/<code>.html, so /error/<code> is a
// page of its own on both hosts; the details are in the address's fragment, which only the browser reads.
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = join(import.meta.dir, "..");
export const SITE = join(ROOT, "site");
export const WEB = join(ROOT, "src", "web");

/** Writes the site into `out`, emptied first. Returns the files written, relative to it. */
export function buildSite(out = join(ROOT, "dist-site")): string[] {
  const target = resolve(out);
  if (target === resolve(ROOT) || target === resolve(SITE) || target === resolve(WEB)) throw new Error(`refusing to build into ${target}`);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(SITE, target, { recursive: true });
  cpSync(join(WEB, "base.css"), join(target, "base.css"));
  // base.css names them (--water); the browser fetches one only where .calm-water is on the page.
  for (const name of ["water.webp", "water-day.webp"]) cpSync(join(WEB, name), join(target, name));
  writeFileSync(join(target, "fonts.css"), fontFaces(readFileSync(join(WEB, "base.css"), "utf8")));
  cpSync(join(WEB, "mark.svg"), join(target, "mark.svg"));
  cpSync(join(WEB, "fonts"), join(target, "fonts"), { recursive: true });
  if (!existsSync(join(target, "index.html"))) throw new Error("site/index.html is missing");
  for (const code of errorCodes()) copyFileSync(join(target, "error", "index.html"), join(target, "error", `${code}.html`));
  return list(target);
}

/** The @font-face rules of a stylesheet, and nothing else of it. */
export function fontFaces(css: string): string {
  const faces = css.match(/@font-face\s*\{[^}]*\}/g) ?? [];
  if (!faces.length) throw new Error("base.css has no @font-face");
  return `${faces.join("\n")}\n`;
}

/** The pictures a page marks as placeholders (data-placeholder): stand-ins until the finished render is in site/img/. */
export function placeholders(dir: string): string[] {
  const html = readFileSync(join(dir, "brand", "index.html"), "utf8");
  return [...html.matchAll(/<img[^>]*\ssrc="([^"]+)"[^>]*\sdata-placeholder\b/g)].map((m) => m[1]!.split("/").pop()!);
}

/** The codes the error page explains (site/error/codes.js). */
export function errorCodes(): string[] {
  const { CODES } = require(join(SITE, "error", "codes.js")) as { CODES: Record<string, unknown> };
  const codes = Object.keys(CODES);
  for (const code of codes) if (!/^[a-z][a-z0-9-]*$/.test(code)) throw new Error(`error code ${code} is not a slug`);
  return codes;
}

function list(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`])).sort();
}

if (import.meta.main) {
  const out = process.argv[2] ?? join(ROOT, "dist-site");
  const files = buildSite(out);
  console.log(`built ${files.length} files into ${resolve(out)}`);
  const standIns = placeholders(resolve(out));
  if (standIns.length) console.log(`placeholder pictures on the brand page: ${standIns.join(", ")}`);
}

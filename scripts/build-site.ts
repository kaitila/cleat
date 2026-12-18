// Builds the landing page: `bun scripts/build-site.ts [out]` writes dist-site/ (or `out`).
// It copies site/ (the page, its stylesheet and script)
// and, beside them, the app's own design system: src/web/base.css (every token the page uses) and
// the fonts it names, with their licences, and the app's mark (src/web/mark.svg, the favicon). The page then asks no other host for anything, and
// its links are relative, so it works from any folder (/cleat/ on GitHub Pages).
// The error page (site/error/, D0089) is copied once per code, as error/<code>.html, so /error/<code> is a
// page of its own on both hosts; the details are in the address's fragment, which only the browser reads.
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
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
  cpSync(join(WEB, "mark.svg"), join(target, "mark.svg"));
  cpSync(join(WEB, "fonts"), join(target, "fonts"), { recursive: true });
  if (!existsSync(join(target, "index.html"))) throw new Error("site/index.html is missing");
  for (const code of errorCodes()) copyFileSync(join(target, "error", "index.html"), join(target, "error", `${code}.html`));
  return list(target);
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
}

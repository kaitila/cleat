// Makes the website's pictures (site/img/*.jpg, D0092) from the finished renders:
//   bun scripts/site-art.ts <folder of PNG renders> [name ...]
// Each render is 16:9 and named as in ART. One that isn't in the folder yet is skipped, and its picture stays
// as it is; once a placeholder's render is in, take data-placeholder off its <img> in site/brand/index.html.
// The grounds are very smooth, and a plain JPEG turns them into steps and blocks, so a grain too fine to see
// is laid over them first. Needs ffmpeg and cjpeg on the PATH; nothing in the app or its build does.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { $ } from "bun";

const IMG = join(import.meta.dir, "..", "site", "img");
const WIDTH = 2400;
/** A picture's name on the site, and the render it is made from. */
export const ART: Record<string, string> = { rings: "links_wide", glass: "vessel", ash: "ash", porcelain: "knot_wide", stone: "stones", water: "water" };
/** The rings for a screen held upright: the first two, and the plaster carried on above them and, for the links, below.
    In 16 bits with a grain of one 8-bit step, so the carried plaster has no edges where it changes tone. */
const TALL =
  "crop=1500:1350:820:0,format=gbrp16le,split=3[a][b][c];[b]crop=1500:8:0:0,gblur=sigma=60:steps=3,scale=1500:1900:flags=bicubic[t];" +
  "[c]crop=1500:8:0:1342,gblur=sigma=30:steps=3,scale=1500:350:flags=bicubic[u];[t][a][u]vstack=inputs=3,scale=1200:-2,format=gbrp16le,geq=r='r(X,Y)+random(1)*512-256':g='g(X,Y)+random(2)*512-256':b='b(X,Y)+random(3)*512-256'";

async function make(from: string, filter: string, name: string): Promise<void> {
  const to = join(IMG, `${name}.jpg`);
  const graph = `[0]${filter},format=gbrp,noise=alls=5:allf=u,format=rgb24`;
  await $`ffmpeg -loglevel error -i ${from} -filter_complex ${graph} -f image2pipe -c:v ppm - | cjpeg -quality 92 -optimize -progressive -outfile ${to}`;
  console.log(`${name}.jpg ${Math.round(Bun.file(to).size / 1024)} KB`);
}

if (import.meta.main) {
  const [folder, ...only] = process.argv.slice(2);
  if (!folder) throw new Error("usage: bun scripts/site-art.ts <folder of PNG renders> [name ...]");
  for (const [name, render] of Object.entries(ART)) {
    if (only.length && !only.includes(name)) continue;
    const from = join(resolve(folder), `${render}.png`);
    if (!existsSync(from)) {
      console.log(`${name}.jpg kept: no ${render}.png yet`);
      continue;
    }
    await make(from, `scale=${WIDTH}:-2`, name);
    if (name === "rings") await make(from, TALL, "rings-tall");
  }
}

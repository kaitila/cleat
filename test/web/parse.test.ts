// Every page script must parse as a module: one that doesn't takes its whole page down with it
// (a repeated name in dock.js once left the dock blank), and nothing else in the suite loads them all.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const WEB = join(import.meta.dir, "..", "..", "src", "web");
const transpiler = new Bun.Transpiler({ loader: "js" });

for (const name of readdirSync(WEB).filter((f) => f.endsWith(".js"))) {
  test(`${name} parses`, () => {
    expect(() => transpiler.transformSync(readFileSync(join(WEB, name), "utf8"))).not.toThrow();
  });
}

// What a person sees of a pseudo-terminal's output: for the scripts that run setup and the install line for real.

/** A screen that keeps every line (no scrolling away): enough of a terminal for what clack and the ui write. `cut` is told each line the terminal had to break. */
export function render(raw: string, cols: number, cut: (line: string) => void = () => {}): string {
  const rows: string[][] = [[]];
  let x = 0;
  let y = 0;
  const row = (n: number) => {
    while (rows.length <= n) rows.push([]);
    return rows[n]!;
  };
  const put = (ch: string) => {
    if (x >= cols) {
      cut(row(y).join(""));
      x = 0;
      y++;
    }
    const r = row(y);
    while (r.length < x) r.push(" ");
    r[x] = ch;
    x += Math.max(1, Bun.stringWidth(ch));
  };
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "\x1b") {
      const csi = /^\x1b\[([?0-9;]*)([A-Za-z])/.exec(raw.slice(i, i + 16));
      if (csi) {
        i += csi[0].length - 1;
        const n = Number(csi[1]?.replace("?", "").split(";")[0] || 1);
        const r = row(y);
        switch (csi[2]) {
          case "A": y = Math.max(0, y - n); break;
          case "B": y += n; break;
          case "C": x += n; break;
          case "D": x = Math.max(0, x - n); break;
          case "G": x = n - 1; break;
          case "H": { const [a = 1, b = 1] = (csi[1] ?? "").split(";").map((v) => Number(v || 1)); y = a - 1; x = b - 1; break; }
          case "K": if (csi[1] === "2") r.length = 0; else if (csi[1] === "1") r.fill(" ", 0, x); else r.length = Math.min(r.length, x); break;
          case "J": r.length = Math.min(r.length, x); rows.length = Math.min(rows.length, y + 1); break;
          default: break; // m (colour), l and h (cursor shown or hidden)
        }
        continue;
      }
      const osc = /^\x1b\][^\x07]*\x07/.exec(raw.slice(i));
      if (osc) i += osc[0].length - 1;
      else if (/[78()]/.test(raw[i + 1] ?? "")) i += raw[i + 1] === "(" || raw[i + 1] === ")" ? 2 : 1;
      continue;
    }
    if (ch === "\r") x = 0;
    else if (ch === "\n") y++;
    else if (ch === "\b") x = Math.max(0, x - 1);
    else if (ch >= " ") put(ch);
  }
  return rows.map((r) => r.join("").trimEnd()).join("\n").replace(/\n+$/, "\n");
}

// How every command prints: the same marks, colours and spinners, and plain lines when there is no terminal.
// A terminal to write to (stdout a TTY, no CI, TERM not dumb) gets spinners; with stdin one too it gets prompts.
// The install line's setup has only the first: its stdin is the pipe from curl (D0094). Colour follows NO_COLOR,
// FORCE_COLOR and whether stdout is a TTY. Without a terminal nothing moves the cursor.
import { closeSync, constants, openSync, readSync } from "node:fs";
import { open } from "node:fs/promises";
import { Writable } from "node:stream";

type Env = Record<string, string | undefined>;

export interface Term {
  /** Prompts: `live`, and stdin is a TTY too. */
  interactive: boolean;
  /** Spinners, cursor movement and wrapping: stdout is a TTY, CI is not set, TERM is not dumb. `interactive` when left out. */
  live?: boolean;
  /** Colour codes: FORCE_COLOR, else none with NO_COLOR, else only to a TTY outside CI with a TERM that is not dumb. */
  color: boolean;
  /** How many colours: 16 (the default), 256 or 16 million. */
  depth?: Depth;
  /** Unicode marks; plain ASCII ones on a Windows console without a modern terminal, or TERM=linux. */
  unicode: boolean;
  /** The terminal's width, for spinner lines that must not wrap. */
  columns: number;
  /**
   * Clickable links (OSC 8): a short text that opens a long URL. Terminals known to draw them; FORCE_HYPERLINK=1
   * or 0 decides. Without them a terminal shows the short address alone, and a pipe the whole URL (ui.link).
   */
  links?: boolean;
}

/** 16 colours (the terminal's own), 256, or 24-bit. */
export type Depth = 16 | 256 | 16777216;

interface Tty {
  isTTY?: boolean;
  columns?: number;
}

/** What this process's terminal allows. */
export function termOf(env: Env = process.env, stdin: Tty = process.stdin, stdout: Tty = process.stdout): Term {
  const dumb = env.TERM === "dumb";
  const ci = env.CI !== undefined && env.CI !== "" && env.CI !== "0" && env.CI !== "false";
  const tty = stdout.isTTY === true;
  let color: boolean;
  const force = env.FORCE_COLOR;
  if (force !== undefined) color = force !== "0" && force !== "false";
  else if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") color = false;
  else color = tty && !dumb && !ci;
  const unicode = process.platform !== "win32" ? env.TERM !== "linux" : Boolean(env.WT_SESSION || env.TERM_PROGRAM);
  const links = env.FORCE_HYPERLINK !== undefined ? env.FORCE_HYPERLINK !== "0" && env.FORCE_HYPERLINK !== "false" : tty && !ci && !dumb && hyperlinks(env);
  const live = tty && !ci && !dumb;
  return { interactive: live && stdin.isTTY === true, live, color, depth: depthOf(env), unicode, columns: stdout.columns || 80, links };
}

/** The colours a terminal says it has: FORCE_COLOR's 2 and 3, COLORTERM, then TERM. */
export function depthOf(env: Env): Depth {
  if (env.FORCE_COLOR === "3") return 16777216;
  if (env.FORCE_COLOR === "2") return 256;
  if (env.FORCE_COLOR === "1") return 16;
  if (env.COLORTERM === "truecolor" || env.COLORTERM === "24bit") return 16777216;
  return env.TERM?.includes("256color") ? 256 : 16;
}

/** Terminals that draw OSC 8 links. Apple's Terminal and tmux are left out. */
function hyperlinks(env: Env): boolean {
  if (env.TMUX) return false;
  if (["iTerm.app", "WezTerm", "vscode", "ghostty", "Hyper", "Tabby", "rio", "WarpTerminal"].includes(env.TERM_PROGRAM ?? "")) return true;
  if (env.WT_SESSION || env.KITTY_WINDOW_ID || env.KONSOLE_VERSION) return true;
  if (env.TERM === "xterm-kitty" || env.TERM === "xterm-ghostty") return true;
  return Number(env.VTE_VERSION ?? 0) >= 5000;
}

/** A clickable link: `text` that opens `url` (OSC 8). */
export function hyperlink(text: string, url: string): string {
  return `\x1b]8;;${url}\x07${text}\x1b]8;;\x07`;
}

export interface Paint {
  bold(s: string): string;
  dim(s: string): string;
  green(s: string): string;
  red(s: string): string;
  yellow(s: string): string;
  cyan(s: string): string;
  gray(s: string): string;
}

const sgr = (open: number, close: number) => (s: string) => `\x1b[${open}m${s}\x1b[${close}m`;
const same = (s: string) => s;

/**
 * The brand's soft colours (D0094), by what each says: sea done, rose failed, sand needs you, fjord a command or
 * a link, fog the quiet words. A terminal doesn't say whether it is light or dark, so each is the middle of the
 * day and night pair, where it reads on both (at least 4:1 on white and on the dark window; test/cli.test.ts),
 * then the nearest of 256. With 16 colours they are the terminal's own.
 */
export const TONES = {
  sea: { rgb: [100, 129, 122], ansi256: 66 },
  rose: { rgb: [165, 108, 103], ansi256: 131 },
  sand: { rgb: [164, 112, 60], ansi256: 137 },
  fjord: { rgb: [91, 130, 136], ansi256: 66 },
  fog: { rgb: [116, 125, 129], ansi256: 244 },
} as const satisfies Record<string, { rgb: readonly [number, number, number]; ansi256: number }>;

/** The code that opens a tone, at a depth of 256 or more. */
export function toneOpen(tone: keyof typeof TONES, depth: Depth): string {
  const t = TONES[tone];
  return depth === 256 ? `\x1b[38;5;${t.ansi256}m` : `\x1b[38;2;${t.rgb.join(";")}m`;
}

export function paint(color: boolean, depth: Depth = 16): Paint {
  if (!color) return { bold: same, dim: same, green: same, red: same, yellow: same, cyan: same, gray: same };
  if (depth > 16) {
    const tone = (name: keyof typeof TONES) => (s: string) => `${toneOpen(name, depth)}${s}\x1b[39m`;
    return { bold: sgr(1, 22), dim: tone("fog"), green: tone("sea"), red: tone("rose"), yellow: tone("sand"), cyan: tone("fjord"), gray: tone("fog") };
  }
  return { bold: sgr(1, 22), dim: sgr(2, 22), green: sgr(32, 39), red: sgr(31, 39), yellow: sgr(33, 39), cyan: sgr(36, 39), gray: sgr(90, 39) };
}

/** Colour codes (SGR), and every other escape sequence. */
const SGR = /\x1b\[[0-9;]*m/g;
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;

export function stripColor(s: string): string {
  return s.replace(SGR, "");
}

export function stripAnsi(s: string): string {
  return s.replace(ANSI, "");
}

/** How a step or check ended: done, failed, skipped (or optional and missing), or done with something to notice. */
export type State = "ok" | "fail" | "skip" | "warn";

export interface Marks {
  ok: string;
  fail: string;
  skip: string;
  warn: string;
  bar: string;
  start: string;
  end: string;
  step: string;
  cancel: string;
  /** The spinner's frames: the living mark, the Ledge in braille. */
  frames: string[];
  /** The frames in one column, for a line with no margin to grow into. */
  narrow: string[];
}

/**
 * The Ledge (D0044) as a liquid (D0092), in two braille cells: the dot rests over the bar, falls, melts into it, and
 * surfaces; then it rests again. Each letter is the second cell: t(op), m(iddle), l(ow), g(one, in the bar).
 */
const DIVE = "tttttttttttttt" + "ml" + "ggggg" + "lm" + "t";
const CELL: Record<string, string> = { t: "⣁", m: "⣂", l: "⣄", g: "⣀" };

export function marks(unicode: boolean): Marks {
  return unicode
    ? { ok: "✓", fail: "✗", skip: "–", warn: "▲", bar: "│", start: "┌", end: "└", step: "◇", cancel: "■", frames: [...DIVE].map((f) => `⣀${CELL[f]}`), narrow: [...DIVE].map((f) => CELL[f]!) }
    : { ok: "+", fail: "x", skip: "-", warn: "!", bar: "|", start: "T", end: "-", step: "o", cancel: "x", frames: ["-", "\\", "|", "/"], narrow: ["-", "\\", "|", "/"] };
}

export interface Spinner {
  /** A progress line beside the title: the newest line a step printed. Without a terminal it is not printed. */
  update(line: string): void;
  /** Ends it: the mark for the state, then the text (the title when none), and under it the extra lines. */
  end(state: State, text?: string, more?: string[]): void;
  /** Ends it without a line: for a spinner that only showed something is happening. */
  clear(): void;
}

export interface Ui {
  readonly term: Term;
  readonly c: Paint;
  readonly m: Marks;
  /** Prints one line (with the guide bar in front, when the ui has one). */
  line(text?: string): void;
  /** The mark for a state, coloured. */
  mark(state: State): string;
  /** A spinner on a terminal; without one, nothing until it ends, then one line. */
  spin(title: string): Spinner;
  /** The frame's first line: the name, and what this run is. */
  intro(title: string): void;
  /** A numbered step's heading. */
  step(n: number, title: string): void;
  /** The frame's last line. */
  outro(text: string): void;
  /**
   * A link under a label: the label and `short`, which opens `url` on a terminal that draws links. On another
   * terminal `short` stands alone (it must be an address that works by itself); in a pipe the URL is whole, on a line
   * of its own, not wrapped or framed, for whoever reads the output later.
   */
  link(label: string, url: string, short: string): void;
  /** A command to copy, under its label: never wrapped or indented, so what is copied is the command. Then an empty line. */
  command(label: string, text: string): void;
  /**
   * A yes or no on the terminal itself, also when stdin is something else (`curl | sh`); Enter is yes. `before`: lines
   * said first, only when it can be asked. Null when there is no terminal to ask on.
   */
  yes(question: string, before?: string[]): Promise<boolean | null>;
  /** Runs one step under a spinner; what `done` returns ends the spinner (null: without a line, for a step with nothing to say). A throw ends it as a failure with the error's message. */
  task<T>(title: string, run: (update: (line: string) => void) => Promise<T>, done: (value: T) => Outcome | null, failed?: (error: unknown) => Outcome): Promise<T | undefined>;
}

export interface Outcome {
  state: State;
  text?: string;
  more?: string[];
}

export interface UiOptions {
  term?: Term;
  /** Where the text goes; stdout by default. */
  write?: (text: string) => void;
  /** Lines start with the guide bar (setup's frame) on a terminal. */
  guide?: boolean;
  /** Without the guide, lines start two spaces in: a calm left margin (the install script's, so the two are one list). */
  margin?: boolean;
  /** What Ctrl+C says, at any moment; without it, only under a spinner, and "Stopped". */
  stopped?: string;
  /** Reads one answer, or null without a terminal: the person's own (readTty). Replaced in tests. */
  answer?: () => Promise<string | null>;
}

/** The terminal this runs on, when there is one: what was typed before the question is dropped. */
function ttyReady(): boolean {
  try {
    const fd = openSync("/dev/tty", constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const typed = Buffer.alloc(1024);
      while (readSync(fd, typed) > 0);
    } catch {
      // Nothing more was typed.
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    return false;
  }
}

/** One line typed on the terminal. One read and no more: a stream would go on reading, and take the password meant for sudo. */
async function readTty(): Promise<string | null> {
  const tty = await open("/dev/tty", "r").catch(() => null);
  if (!tty) return null;
  try {
    const { bytesRead, buffer } = await tty.read(Buffer.alloc(1024), 0, 1024, null);
    return bytesRead === 0 ? null : buffer.toString("utf8", 0, bytesRead);
  } catch {
    return null;
  } finally {
    await tty.close().catch(() => {});
  }
}

/** One frame of the living mark: a dive takes about a second, and the rest before the next is longer. */
const FRAME_MS = 100;

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The visible width of a string: its colour and cursor codes left out. */
function width(s: string): number {
  return Bun.stringWidth(stripAnsi(s));
}

/** Cut to `max` visible columns (plain text only), with an ellipsis. */
function fit(s: string, max: number): string {
  if (width(s) <= max) return s;
  let out = "";
  for (const ch of stripAnsi(s)) {
    if (width(out + ch) > max - 1) break;
    out += ch;
  }
  return `${out}…`;
}

/**
 * Splits a line into lines of at most `max` columns, at spaces where it can. A continuation is indented like
 * the line's text: past its leading spaces and a mark ("✓ "). Colour codes are kept and not counted.
 */
export function wrap(text: string, max: number): string[] {
  if (max < 20 || width(text) <= max) return [text];
  const lead = /^(\s*(?:\S\s(?=\S))?)/.exec(stripAnsi(text))?.[1] ?? "";
  const indent = " ".repeat(Math.min(width(lead), 8));
  const out: string[] = [];
  let current = "";
  for (const word of text.split(/(?<= )/)) {
    if (current.trim() !== "" && width(current + word) > max) {
      out.push(current.trimEnd());
      current = indent;
    }
    let w = word;
    // A word longer than a line is cut.
    while (width(current + w) > max && stripAnsi(w).length > 1) {
      const room = max - width(current);
      const plain = stripAnsi(w);
      out.push(current + plain.slice(0, room));
      current = indent;
      w = plain.slice(room);
    }
    current += w;
  }
  if (current.trim() !== "") out.push(current.trimEnd());
  return out;
}

let cursorHidden = false;
function showCursorOnExit(write: (t: string) => void) {
  if (cursorHidden) return;
  cursorHidden = true;
  process.once("exit", () => write("\x1b[?25h"));
}

export function makeUi(options: UiOptions = {}): Ui {
  const term = options.term ?? termOf();
  const write = options.write ?? ((t: string) => void process.stdout.write(t));
  const live = term.live ?? term.interactive;
  const c = paint(term.color, term.depth);
  const m = marks(term.unicode);
  const guide = options.guide === true && term.interactive;
  const prefix = guide ? `${c.gray(m.bar)}  ` : options.margin ? "  " : "";
  const mark = (state: State) => ({ ok: c.green(m.ok), fail: c.red(m.fail), skip: c.dim(m.skip), warn: c.yellow(m.warn) })[state];
  // On a terminal a long line is wrapped inside the frame, its continuation under the text after the mark.
  const wrapped = (l: string) => (live ? wrap(l, term.columns - width(prefix)) : [l]);
  const line = (text = "") => write(text === "" ? `${guide ? c.gray(m.bar) : ""}\n` : `${text.split("\n").flatMap(wrapped).map((l) => prefix + l).join("\n")}\n`);
  const finish = (state: State, text: string, more: string[] = []) => {
    line(`${mark(state)} ${text}`);
    for (const l of more) line(`  ${c.dim(l)}`);
  };

  // One way to stop, whatever is going on: a spinner, a question, or nothing to see.
  const stop = () => {
    write(`\r\x1b[2K${prefix}${c.dim(options.stopped ?? "Stopped")}\n${options.stopped ? "\n" : ""}\x1b[?25h`);
    process.exit(130);
  };
  if (options.stopped && live) process.once("SIGINT", stop);

  const spin = (title: string): Spinner => {
    if (!live) {
      return {
        // Progress is for a terminal: in a pipe only the end is said (a failure carries what was logged).
        update: () => {},
        end: (state, text, more) => finish(state, text ?? title, more),
        clear: () => {},
      };
    }
    let frame = 0;
    let detail = "";
    const began = Date.now();
    showCursorOnExit(write);
    // The mark is two columns wide and takes one from the margin, so the words stay where the step's end puts them.
    const wide = term.unicode && prefix.endsWith(" ");
    const frames = wide ? m.frames : m.narrow;
    const lead = wide ? prefix.slice(0, -1) : prefix;
    const draw = () => {
      const secs = Math.floor((Date.now() - began) / 1000);
      const time = secs >= 3 ? ` · ${secs}s` : "";
      const room = term.columns - width(prefix) - 3;
      // The newest progress first: it goes before the title does where there is no room for both.
      const words = fit(title, room);
      const left = room - width(words) - width(time);
      const tail = detail && left > 8 ? ` · ${fit(detail, left - 3)}` : "";
      write(`\r\x1b[2K${lead}${frames[frame % frames.length]!} ${words}${c.dim(tail + (width(words) + width(time) <= room ? time : ""))}`);
    };
    write("\x1b[?25l");
    draw();
    const timer = setInterval(() => {
      frame++;
      draw();
    }, FRAME_MS);
    const onInt = () => {
      clearInterval(timer);
      stop();
    };
    if (!options.stopped) process.once("SIGINT", onInt);
    return {
      update: (l) => {
        const t = stripAnsi(l).trim();
        if (t !== "") detail = t;
        draw();
      },
      end: (state, text, more) => {
        clearInterval(timer);
        process.removeListener("SIGINT", onInt);
        write("\r\x1b[2K\x1b[?25h");
        finish(state, text ?? title, more);
      },
      clear: () => {
        clearInterval(timer);
        process.removeListener("SIGINT", onInt);
        write("\r\x1b[2K\x1b[?25h");
      },
    };
  };

  return {
    term,
    c,
    m,
    line,
    mark,
    spin,
    link: (label, url, short) => {
      if (live) line(`${c.dim(`${label}:`)} ${term.links ? hyperlink(c.cyan(short), url) : c.cyan(short)}`);
      else {
        line(c.dim(`${label}:`));
        write(`${url}\n`);
      }
    },
    command: (label, text) => {
      line(c.dim(label));
      write(`${text}\n`);
      line();
    },
    intro: (title) => write(guide ? `${c.gray(m.start)}  ${c.bold(title)}\n${c.gray(m.bar)}\n` : `${title}\n\n`),
    step: (n, title) => {
      if (guide) write(`${c.gray(m.bar)}\n${c.cyan(m.step)}  ${c.bold(`${n}  ${title}`)}\n`);
      else write(`\n${n}. ${title}\n`);
    },
    outro: (text) => {
      // Wrapped to the terminal, each line under the first.
      const lines = text.split("\n").flatMap((l) => (live ? wrap(l, term.columns - 3) : [l]));
      if (guide) write(`${c.gray(m.bar)}\n${c.gray(m.end)}  ${lines.join(`\n   `)}\n`);
      else {
        line();
        for (const l of lines) line(l);
      }
    },
    yes: async (question, before = []) => {
      if (!live || (!options.answer && !ttyReady())) return null;
      for (const l of before) line(l);
      write(`${prefix}${question} ${c.dim("[Y/n]")} `);
      const said = await (options.answer ?? readTty)();
      if (said === null) {
        write("\n");
        return null;
      }
      return /^(y|yes)?$/i.test(said.trim());
    },
    task: async (title, run, done, failed) => {
      const s = spin(title);
      let value;
      try {
        value = await run((l) => s.update(l));
      } catch (e) {
        const o = failed ? failed(e) : { state: "fail" as const, text: `${title}: ${errorText(e)}` };
        s.end(o.state, o.text, o.more);
        return undefined;
      }
      const o = done(value);
      if (o) s.end(o.state, o.text, o.more);
      else s.clear();
      return value;
    },
  };
}

/**
 * clack's colours (node:util's styleText: the 16 of the terminal) in ours. Its cyan is the question that is open
 * and its green an answer picked, so both are the sea's and the fjord's here.
 */
export function inTones(text: string, depth: Depth): string {
  if (depth <= 16) return text;
  const tones: Record<string, keyof typeof TONES> = { 31: "rose", 32: "sea", 33: "sand", 36: "fjord", 90: "fog" };
  return text.replace(/\x1b\[(31|32|33|36|90)m/g, (_, code: string) => toneOpen(tones[code]!, depth));
}

/**
 * The stream clack's prompts write to: stdout with their colours in ours (inTones), or, when colour is off, with the
 * colour codes taken out (clack colours through node:util's styleText, which bun does not stop for NO_COLOR).
 */
export function promptOutput(term: Term): NodeJS.WriteStream | Writable {
  if (term.color && (term.depth ?? 16) <= 16) return process.stdout;
  const out = new Writable({
    write(chunk, _enc, cb) {
      process.stdout.write(term.color ? inTones(String(chunk), term.depth ?? 16) : stripColor(String(chunk)), cb);
    },
  });
  Object.defineProperties(out, {
    isTTY: { get: () => process.stdout.isTTY },
    columns: { get: () => process.stdout.columns },
    rows: { get: () => process.stdout.rows },
  });
  process.stdout.on("resize", () => out.emit("resize"));
  return out;
}

/** Electron's modifier names, and the short words keycaps show for them. */
const MODIFIERS: Record<string, string> = {
  command: "Cmd",
  cmd: "Cmd",
  control: "Ctrl",
  ctrl: "Ctrl",
  commandorcontrol: "Ctrl/Cmd",
  cmdorctrl: "Ctrl/Cmd",
  alt: "Alt",
  option: "Option",
  altgr: "AltGr",
  shift: "Shift",
  super: "Super",
  meta: "Meta",
};

const NAMED_KEYS = new Set(
  [
    "Plus", "Space", "Tab", "Capslock", "Numlock", "Scrolllock", "Backspace", "Delete", "Insert", "Return", "Enter",
    "Up", "Down", "Left", "Right", "Home", "End", "PageUp", "PageDown", "Escape", "Esc", "VolumeUp", "VolumeDown",
    "VolumeMute", "MediaNextTrack", "MediaPreviousTrack", "MediaStop", "MediaPlayPause", "PrintScreen",
    "numdec", "numadd", "numsub", "nummult", "numdiv",
  ].map((k) => k.toLowerCase()),
);

function isKey(key: string): boolean {
  const k = key.toLowerCase();
  if (/^[a-z0-9]$/.test(k)) return true;
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(k)) return true;
  if (/^num[0-9]$/.test(k)) return true;
  if (NAMED_KEYS.has(k)) return true;
  return key.length === 1 && ")!@#$%^&*(:;:+=<,_->.?/~`{][|\\}\"'".includes(key);
}

/**
 * Why a string is not an Electron accelerator (docs: "Accelerator"), or null when it is one: modifiers
 * joined by "+", then exactly one key. A global hotkey needs at least one modifier.
 */
export function acceleratorError(value: string): string | null {
  const text = value.trim();
  if (text === "") return "type a hotkey, such as Control+Alt+Space";
  // "+" as the key is written Plus; a trailing "+" alone would be an empty part.
  const parts = text.split("+").map((p) => p.trim());
  if (parts.some((p) => p === "")) return "a hotkey is keys joined by +, such as Control+Alt+Space (the + key is Plus)";
  const key = parts.at(-1)!;
  const mods = parts.slice(0, -1);
  for (const mod of mods) if (!(mod.toLowerCase() in MODIFIERS)) return `${mod} is not a modifier: use Control, Alt, Shift, Command, Super or CommandOrControl`;
  if (key.toLowerCase() in MODIFIERS) return "end with a key, such as Space or K, after the modifiers";
  if (!isKey(key)) return `${key} is not a key Electron knows: use a letter, a digit, F1 to F24, or a name such as Space or Up`;
  if (mods.length === 0) return "add a modifier, such as Control or Alt: a key alone would be taken from every program";
  if (new Set(mods.map((m) => MODIFIERS[m.toLowerCase()])).size !== mods.length) return "each modifier once";
  return null;
}

/** A hotkey in words, as the keys are named: Ctrl+Alt+Space. */
export function keyWords(accelerator: string): string {
  return accelerator
    .split("+")
    .map((p) => MODIFIERS[p.trim().toLowerCase()] ?? p.trim())
    .join("+");
}

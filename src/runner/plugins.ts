// The plugins (D0057, docs/plugins.md): plugins/<id>/plugin.ts in the repo (built in) and beside the
// config file (the person's own), each a tab in the notch. This file finds and loads them, checks what
// they define and what they give back, keeps each one's last view (on disk too, so a tab shows at once
// after a restart), and runs their searches. A plugin is code the person chose to run: it runs in the
// runner's process, but whatever it throws or returns stays its own problem, never the runner's.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, sep } from "node:path";
import { z } from "zod";
import type { PluginContext, PluginDefinition, PluginLoginGoogle } from "../plugin";
import { PLUGIN_ICONS, type PluginDetails, type PluginInfo, type PluginView, type PluginViewResponse, type ServerMessage } from "../shared/protocol";
import { PLUGIN_ID, type PluginSettings } from "./config";
import { GoogleAccounts, type LinkIo, SCOPE } from "./google-accounts";
import { MCP_TOOL, type PluginAgent } from "./plugin-agent";

/** The built-in plugins: the repo's plugins/ folder. */
export const BUILT_IN_DIR = join(import.meta.dir, "..", "..", "plugins");
/** The file a plugin's folder holds. */
export const PLUGIN_FILE = "plugin.ts";
export const DEFAULT_REFRESH_MS = 5 * 60_000;
/** A view() or a search that takes longer is given up. */
export const PLUGIN_TIMEOUT_MS = 90_000;
/**
 * How long importing a plugin may take before a load gives up on it. Bun 1.3 can leave the import of
 * a module graph that held a syntax error, imported again, unsettled forever: a load must still end.
 */
export const IMPORT_TIMEOUT_MS = 10_000;
/** What a view may hold: more is cut off. */
export const MAX_SECTIONS = 20;
export const MAX_ROWS = 200;
export const MAX_TEXT = 500;
export const MAX_TASK = 8000;
/** The longest text a row copies (D0076): longer is dropped, never cut. */
export const MAX_COPY = 2000;
/** What a timeline (D0060) may hold, and an event's details: more is cut off; one longer than this is refused. */
export const MAX_EVENTS = 200;
export const MAX_FIELDS = 40;
export const MAX_PEOPLE = 100;
export const MAX_LINKS = 10;
/** The most badges on one row, field or person (D0070). */
export const MAX_BADGES = 4;
export const MAX_LONG_TEXT = 4000;
export const MAX_TIMELINE_MS = 48 * 3_600_000;
export const MAX_QUERY = 500;
/** The longest key a row can have for its details (D0062). */
export const MAX_KEY = 200;
/** A picture's most bytes (D0068), how many the runner keeps in memory and for how long, and how many load at once per plugin. */
export const MAX_PICTURE_BYTES = 512 * 1024;
export const PICTURES_KEPT = 300;
export const PICTURE_KEEP_MS = 30 * 60_000;
export const PICTURES_AT_ONCE = 4;
export const PICTURE_TIMEOUT_MS = 20_000;
/** More than this many waiting for one plugin's slots is "busy" (503); and the most bytes of pictures kept. */
export const PICTURES_WAITING = 16;
export const PICTURE_BYTES_KEPT = 32 * 1024 * 1024;
/** After a failed refresh, how long showing the tab waits before trying again (Refresh tries at once). */
export const RETRY_MS = 60_000;

const Definition = z.object({
  title: z.string().trim().min(1).max(40),
  about: z.string().trim().min(1).max(80).optional(),
  icon: z.enum(PLUGIN_ICONS).optional(),
  hotkey: z.string().min(1).max(80).optional(),
  tools: z.array(z.string().regex(MCP_TOOL, "a tool is an MCP tool's full name, mcp__<server>__<tool>")).max(50).optional(),
  google: z.array(z.string().regex(SCOPE, "a Google scope is its full URL, https://www.googleapis.com/auth/<scope>")).max(20).optional(),
  enabled: z.boolean().optional(),
  refreshMs: z.number().int().min(1000).optional(),
  keep: z.boolean().optional(),
  view: z.custom<NonNullable<PluginDefinition["view"]>>((v) => typeof v === "function", "view must be a function").optional(),
  search: z
    .object({
      placeholder: z.string().max(80).optional(),
      live: z.boolean().optional(),
      run: z.custom<NonNullable<PluginDefinition["search"]>["run"]>((v) => typeof v === "function", "search.run must be a function"),
    })
    .optional(),
  details: z.custom<NonNullable<PluginDefinition["details"]>>((v) => typeof v === "function", "details must be a function").optional(),
  picture: z.custom<NonNullable<PluginDefinition["picture"]>>((v) => typeof v === "function", "picture must be a function").optional(),
  login: z.custom<NonNullable<PluginDefinition["login"]>>((v) => typeof v === "function", "login must be a function").optional(),
  signedIn: z.custom<NonNullable<PluginDefinition["signedIn"]>>((v) => typeof v === "function", "signedIn must be a function").optional(),
});

const text = (max = MAX_TEXT) => z.string().transform((s) => (s.length > max ? s.slice(0, max - 1) + "…" : s));
/** A link the dock may open: http or https only; anything else is dropped. */
const link = z.string().transform((s) => {
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : undefined;
  } catch {
    return undefined;
  }
});
/** One or two letters, drawn when there is no picture. */
const initials = z.string().transform((v) => [...v.trim()].slice(0, 2).join("").toUpperCase());
const Avatar = z
  .object({
    // A key, not text: cut, it would be another picture's, or none's.
    picture: z.string().min(1).max(MAX_KEY).optional(),
    initials: initials.optional(),
    shape: z.enum(["round", "square"]).optional(),
  })
  .transform((a) => Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined && v !== "")) as { picture?: string; initials?: string; shape?: "round" | "square" });
/** A glyph and a short count (D0070); at most a few, so a line stays one line. */
const Badges = z
  .array(z.object({ icon: z.enum(PLUGIN_ICONS), text: text(12).optional(), label: text(80) }))
  .transform((b) => b.slice(0, MAX_BADGES).map((x) => (x.text ? x : { icon: x.icon, label: x.label })));
const Strength = z.object({ level: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]), label: text(80) });
const Row = z.object({
  title: text(),
  detail: text().optional(),
  meta: text(60).optional(),
  tone: z.enum(["accent", "muted", "error"]).optional(),
  avatar: Avatar.optional(),
  strength: Strength.optional(),
  badges: Badges.optional(),
  url: link.optional(),
  task: text(MAX_TASK).optional(),
  // Not cut: part of a code is a wrong code.
  copy: z
    .string()
    .transform((s) => (s.length > 0 && s.length <= MAX_COPY ? s : undefined))
    .optional(),
  // Not cut as text is: part of a key would be another row's, or none's.
  more: z.string().min(1).max(MAX_KEY).optional(),
});
/** What an event and a row's details have in common. */
const shared = {
  fields: z
    .array(z.object({ label: text(60), text: text(), copy: z.boolean().optional(), group: text(60).optional(), strength: Strength.optional(), badges: Badges.optional() }))
    .transform((f) => f.slice(0, MAX_FIELDS))
    .optional(),
  people: z
    .array(z.object({ name: text(), detail: text(120).optional(), tone: z.enum(["accent", "muted", "error"]).optional(), avatar: Avatar.optional(), strength: Strength.optional(), badges: Badges.optional() }))
    .transform((p) => p.slice(0, MAX_PEOPLE))
    .optional(),
  text: text(MAX_LONG_TEXT).optional(),
  links: z
    .array(z.object({ label: text(60), url: link }))
    .transform((l) => l.filter((x) => x.url !== undefined).slice(0, MAX_LINKS) as { label: string; url: string }[])
    .optional(),
};
const Details = z.object({ ...shared, peopleTitle: text(80).optional(), peopleGroup: text(60).optional() });
/** An instant: ISO 8601 with its offset, so it means the same wherever it is read. */
const instant = z.iso.datetime({ offset: true, error: "a time is ISO 8601 with an offset, such as 2026-11-30T09:30:00+02:00" });
const Event = z
  .object({
    id: z.string().min(1).max(MAX_TEXT),
    title: text(),
    start: instant,
    end: instant,
    allDay: z.boolean().optional(),
    meta: text(60).optional(),
    detail: text().optional(),
    tone: z.literal("muted").optional(),
    ...shared,
    task: text(MAX_TASK).optional(),
  })
  // One that ends before it starts has no length.
  .transform((e) => (Date.parse(e.end) < Date.parse(e.start) ? { ...e, end: e.start } : e));
const Timeline = z
  .object({
    title: text(80).optional(),
    start: instant,
    end: instant,
    timeZone: z
      .string()
      .refine((zone) => {
        try {
          return Boolean(new Intl.DateTimeFormat("en-US", { timeZone: zone }));
        } catch {
          return false;
        }
      }, "not a time zone this machine knows")
      .optional(),
    // An id is an event's own: a second one with it is left out.
    events: z.array(Event).transform((list) => list.filter((e, i) => list.findIndex((o) => o.id === e.id) === i).slice(0, MAX_EVENTS)),
    empty: text().optional(),
  })
  .refine((t) => {
    const ms = Date.parse(t.end) - Date.parse(t.start);
    return ms > 0 && ms <= MAX_TIMELINE_MS;
  }, "a timeline ends after it starts, at most 48 hours later");
const View = z.object({
  timeline: Timeline.optional(),
  sections: z
    .array(z.object({ title: text(80).optional(), rows: z.array(Row).transform((r) => r.slice(0, MAX_ROWS)), empty: text().optional() }))
    .transform((s) => s.slice(0, MAX_SECTIONS)),
  note: text().optional(),
});

/** A plugin's view as the pages get it: checked, cut to size, and with only http(s) links; or why it is not one. */
export function cleanView(value: unknown): PluginView | { error: string } {
  const parsed = View.safeParse(value);
  if (!parsed.success) return { error: `the plugin gave back something that is not a view: ${z.prettifyError(parsed.error)}` };
  const view: PluginView = {
    ...(parsed.data.timeline ? { timeline: parsed.data.timeline } : {}),
    sections: parsed.data.sections.map((s) => ({
      ...(s.title ? { title: s.title } : {}),
      rows: s.rows.map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined && v !== "")) as unknown as PluginView["sections"][number]["rows"][number]),
      ...(s.empty ? { empty: s.empty } : {}),
    })),
    ...(parsed.data.note ? { note: parsed.data.note } : {}),
  };
  return view;
}

/** A row's details as the page gets them, checked as cleanView does; or why they are not details. */
export function cleanDetails(value: unknown): PluginDetails | { error: string } {
  const parsed = Details.safeParse(value);
  return parsed.success ? parsed.data : { error: `the plugin gave back something that is not details: ${z.prettifyError(parsed.error)}` };
}

/** An image's type from its first bytes: PNG, JPEG, GIF or WebP, never SVG (it can hold script); or null. */
export function pictureType(bytes: Uint8Array): string | null {
  const at = (i: number, ...b: number[]) => b.every((x, j) => bytes[i + j] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

/** A plugin's picture as the runner keeps and serves it. */
export interface Picture {
  type: string;
  bytes: Uint8Array;
}

/** A plugin's definition from its module's default export, or why it is not one. */
export function definitionOf(module: unknown): PluginDefinition | { error: string } {
  const value = (module as { default?: unknown } | null)?.default;
  if (value === undefined) return { error: `${PLUGIN_FILE} has no default export` };
  const parsed = Definition.safeParse(value);
  if (!parsed.success) return { error: z.prettifyError(parsed.error) };
  if (!parsed.data.view && !parsed.data.search) return { error: "a plugin needs a view(), a search, or both" };
  return parsed.data as PluginDefinition;
}

interface Loaded {
  id: string;
  dir: string;
  builtIn: boolean;
  definition: PluginDefinition | null;
  error: string | null;
}

interface Cached {
  view: PluginView | null;
  at: string | null;
  error: string | null;
  /** When the last refresh failed (ms), or 0. */
  failedAt: number;
  running: Promise<void> | null;
}

export interface PluginsOptions {
  builtInDir: string;
  userDir: string;
  /** The config's `plugins`, as it is now. */
  settings: () => PluginSettings;
  dataDir: string;
  agent: PluginAgent;
  send: (message: ServerMessage) => void;
  log?: (...parts: unknown[]) => void;
  /** The runner's Google accounts (D0081). Default: a store in `dataDir`. */
  google?: GoogleAccounts;
  /** Default IMPORT_TIMEOUT_MS. */
  importTimeoutMs?: number;
}

/** The plugin folders in `dir`: each folder with a plugin.ts and an id-shaped name. */
function folders(dir: string): string[] {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && PLUGIN_ID.test(d.name) && existsSync(join(dir, d.name, PLUGIN_FILE)))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

/** Cleat's own code. A plugin shares the runner's copy of it, so a reload never imports it again. */
const OWN_CODE = realpathSync(join(import.meta.dir, "..")) + sep;
const LOADERS: Record<string, "ts" | "tsx" | "jsx"> = { ".ts": "ts", ".mts": "ts", ".cts": "ts", ".tsx": "tsx", ".js": "jsx", ".mjs": "jsx", ".cjs": "jsx", ".jsx": "jsx" };

/** A file of a plugin: a hash of its content and of where its imports lead, and the files it imports itself. */
interface PluginFile {
  hash: string;
  /** `lazy`: by `import()` or `require()`, so it loads only when that line runs. */
  imports: { file: string; lazy: boolean }[];
  /** It doesn't compile, or imports something that isn't there. */
  broken: boolean;
}

/** The plugin file `entry` and every file it imports, directly or not: not packages, nor Cleat's own code. */
function pluginFiles(entry: string): Map<string, PluginFile> {
  const files = new Map<string, PluginFile>();
  const visit = (file: string) => {
    if (files.has(file)) return;
    const found: PluginFile = { hash: "", imports: [], broken: false };
    files.set(file, found);
    const parts: string[] = [];
    try {
      const content = readFileSync(file);
      parts.push(Bun.hash(content).toString(36));
      if (extname(file) === ".json") JSON.parse(content.toString());
      const loader = LOADERS[extname(file)];
      for (const { path, kind } of loader ? new Bun.Transpiler({ loader }).scanImports(content) : []) {
        let to: string | null = null;
        try {
          to = Bun.resolveSync(path, dirname(file));
        } catch {
          // Not there (yet): the hash changes once it is.
          if (kind === "import-statement") found.broken = true;
        }
        parts.push(`${path} ${to}`);
        const isPackage = !/^(\.|\/|file:)/.test(path) && to?.includes(`${sep}node_modules${sep}`);
        if (to && isAbsolute(to) && !isPackage && !to.startsWith(OWN_CODE)) found.imports.push({ file: to, lazy: kind !== "import-statement" });
      }
    } catch {
      // Unreadable, or a syntax error: importing it says so.
      found.broken = true;
    }
    found.hash = parts.join("\n");
    for (const i of found.imports) visit(i.file);
  };
  visit(entry);
  return files;
}

/** `from` and what it imports, directly or not; without `lazy`, only what loads along with it. */
function reach(files: Map<string, PluginFile>, from: string, lazy: boolean): string[] {
  const seen = new Set([from]);
  for (const file of seen) for (const i of files.get(file)!.imports) if (lazy || !i.lazy) seen.add(i.file);
  return [...seen];
}

/**
 * Plugin entries whose import never settled. Bun can't drop a module that is still loading, so importing
 * it again would wait on the same import: only a runner restart loads it again.
 */
const stuck = new Set<string>();
const STUCK = "importing it never finished. To load it again, in a terminal: cleat restart";

/** What each plugin file and all it imports held when it was last imported; "" for one that has to be imported again. */
const imported = new Map<string, string>();

/**
 * Imports a plugin file as it is now, with the files it imports. Bun keeps a module once imported, by
 * its path: one that changed, or that imports one that did, is dropped from `require.cache` (ES modules
 * are in it too) first. An unchanged one stays, with its state, and so does one two plugins share.
 */
async function importFresh(path: string, timeoutMs: number): Promise<unknown> {
  const entry = realpathSync(path);
  if (stuck.has(entry)) throw new Error(STUCK);
  const files = pluginFiles(entry);
  for (const file of files.keys()) {
    const now = reach(files, file, true)
      .sort()
      .map((f) => `${f}\n${files.get(f)!.hash}`)
      .join("\n");
    const before = imported.get(file);
    if (before !== undefined && before !== now) delete require.cache[file];
    imported.set(file, now);
  }
  try {
    let settled = false;
    const work = import(entry).finally(() => (settled = true));
    try {
      return await withTimeout(work, timeoutMs, "importing it");
    } catch (e) {
      if (!settled) {
        stuck.add(entry);
        throw new Error(STUCK);
      }
      throw e;
    }
  } catch (e) {
    // The next reload tries again. Bun can't drop a file that was loaded but never ran (one that lacks an
    // export another file wants, or comes after one that failed), so each such file is run by itself here.
    // Not one that is broken or leads to one: importing that again may never settle (bun 1.3).
    const unfinished = reach(files, entry, false).filter((f) => !(f in require.cache));
    for (const file of unfinished) {
      imported.set(file, "");
      if (file !== entry && !reach(files, file, false).some((f) => files.get(f)!.broken)) await withTimeout(import(file), timeoutMs, "importing it").catch(() => {});
    }
    throw e;
  }
}

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms < 1000 ? `${ms} ms` : `${Math.round(ms / 1000)} s`}`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class Plugins {
  private loaded = new Map<string, Loaded>();
  private cache = new Map<string, Cached>();
  /** Each plugin's search under way, aborted by a newer one. */
  private searches = new Map<string, AbortController>();
  /** Each plugin's details under way, aborted by newer ones. */
  private opening = new Map<string, AbortController>();
  /** Pictures (D0068) by plugin and key, in memory only, oldest first; null: the plugin has none. */
  private pictures = new Map<string, { at: number; picture: Picture | null }>();
  /** Pictures being loaded, so one asked for twice loads once; and each plugin's queue of them. */
  private loadingPictures = new Map<string, Promise<Picture | null>>();
  private pictureSlots = new Map<string, { busy: number; waiting: { go: () => void }[] }>();
  private pictureBytes = 0;
  private stopping = new AbortController();
  private loads = 0;

  /** The linked Google accounts the plugins use (D0081). */
  readonly google: GoogleAccounts;

  constructor(private readonly options: PluginsOptions) {
    this.google = options.google ?? new GoogleAccounts({ dataDir: options.dataDir, wanted: () => this.googleScopes() });
  }

  /**
   * The Google scopes linking an account asks for: the ones the plugins that are on declare, or, when
   * none of those does, every built-in plugin's (so linking before turning one on still covers them).
   */
  googleScopes(): string[] {
    const on = new Set(this.list().filter((p) => p.enabled).map((p) => p.id));
    const declared = (pick: (p: Loaded) => boolean) => [...this.loaded.values()].filter(pick).flatMap((p) => p.definition?.google ?? []);
    const scopes = declared((p) => on.has(p.id));
    return [...new Set(scopes.length ? scopes : declared((p) => p.builtIn))].sort();
  }

  /** The plugins that use Google: their views are worked out again after an account changed. */
  refreshGoogle(): void {
    this.changed();
    for (const p of this.loaded.values()) if (p.definition?.google?.length && p.definition.view && this.cache.has(p.id)) this.view(p.id, true);
  }

  /** Finds and imports every plugin, again on each call (changed files are imported afresh), and sends the new list. */
  async load(): Promise<void> {
    const load = ++this.loads;
    const found = new Map<string, Loaded>();
    const dirs: [string, boolean][] = [
      [this.options.builtInDir, true],
      [this.options.userDir, false],
    ];
    for (const [dir, builtIn] of dirs) {
      for (const id of folders(dir)) {
        // The person's own plugin of a built-in one's id takes its place.
        const file = join(dir, id, PLUGIN_FILE);
        let definition: PluginDefinition | null = null;
        let error: string | null = null;
        try {
          const module: unknown = await importFresh(file, this.options.importTimeoutMs ?? IMPORT_TIMEOUT_MS);
          const d = definitionOf(module);
          if ("error" in d) error = d.error;
          else definition = d;
        } catch (e) {
          error = `${PLUGIN_FILE} could not be loaded: ${message(e)}`;
        }
        found.set(id, { id, dir: join(dir, id), builtIn, definition, error });
      }
    }
    if (load !== this.loads) return;
    this.loaded = found;
    for (const id of this.cache.keys()) if (!found.has(id)) this.cache.delete(id);
    // Every kept picture goes: a plugin loaded again may give others.
    for (const name of [...this.pictures.keys()]) this.forgetPicture(name);
    this.changed();
    // A view shown before is worked out again by the plugin as loaded now, and its plugin_view redraws
    // an open tab: what a changed view() gives shows after Reload, not once refreshMs has passed.
    for (const id of [...this.cache.keys()]) if (this.usable(id)?.definition.view) this.view(id, true);
  }

  /** Sends the list again (after a load, or a plugin's settings changed). */
  changed(): void {
    this.options.send({ type: "plugins", plugins: this.list() });
  }

  list(): PluginInfo[] {
    const settings = this.options.settings();
    return [...this.loaded.values()]
      .sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.id.localeCompare(b.id))
      .map((p) => {
        const d = p.definition;
        const s = settings[p.id] ?? {};
        return {
          id: p.id,
          title: d?.title ?? p.id,
          about: d?.about ?? null,
          icon: d?.icon ?? "list",
          builtIn: p.builtIn,
          enabled: p.error === null && (s.enabled ?? d?.enabled ?? !p.builtIn),
          hotkey: s.hotkey !== undefined ? s.hotkey : (d?.hotkey ?? null),
          view: Boolean(d?.view),
          search: Boolean(d?.search),
          details: Boolean(d?.details),
          pictures: Boolean(d?.picture),
          placeholder: d?.search ? (d.search.placeholder ?? `Search ${d.title}`) : null,
          live: d?.search?.live === true,
          tools: d?.tools ?? [],
          google: d?.google ?? [],
          login: Boolean(d?.login),
          signedIn: d?.login ? this.signedIn(p.id, d) : null,
          error: p.error,
        } satisfies PluginInfo;
      });
  }

  has(id: string): boolean {
    return this.loaded.has(id);
  }

  /** What the plugin's signedIn() says; null without one, or when it throws or answers something else. */
  private signedIn(id: string, d: PluginDefinition): boolean | null {
    if (!d.signedIn) return null;
    try {
      const answer: unknown = d.signedIn({ id, options: this.options.settings()[id]?.options ?? {}, dataDir: join(this.options.dataDir, "plugins", id), googleAccounts: this.google.list() });
      return typeof answer === "boolean" ? answer : null;
    } catch {
      return null;
    }
  }

  /**
   * What the runner's sign-in needs to run plugin `id`'s login() (logins.ts, D0077): its title, its
   * login, its options, its data folder and its ctx.google for the login's dialog (D0081). Null when it
   * isn't loaded, can't load, or has no login. A plugin that is off can still be signed in, so it works
   * once it is turned on.
   */
  loginOf(id: string): {
    title: string;
    login: NonNullable<PluginDefinition["login"]>;
    options: Record<string, unknown>;
    dataDir: string;
    google: (io: LinkIo) => PluginLoginGoogle;
  } | null {
    const d = this.loaded.get(id)?.definition;
    if (!d?.login) return null;
    const options = this.options.settings()[id]?.options ?? {};
    return { title: d.title, login: d.login, options, dataDir: this.folder(id), google: (io) => this.google.forLogin(d.google ?? [], { ...io, options }) };
  }

  /** The plugin, when it is loaded, has no error and is on. */
  private usable(id: string): { loaded: Loaded; definition: PluginDefinition } | null {
    const loaded = this.loaded.get(id);
    const info = this.list().find((p) => p.id === id);
    if (!loaded?.definition || !info?.enabled) return null;
    return { loaded, definition: loaded.definition };
  }

  private folder(id: string): string {
    const dir = join(this.options.dataDir, "plugins", id);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  private context(id: string, definition: PluginDefinition, signal: AbortSignal): PluginContext {
    const allowed = definition.tools ?? [];
    const dataDir = this.folder(id);
    const log = this.options.log ?? console.log;
    return {
      id,
      options: this.options.settings()[id]?.options ?? {},
      dataDir,
      signal,
      tool: async <T>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
        if (!allowed.includes(name)) throw new Error(`${name} is not in the plugin's tools`);
        const result = await this.options.agent.tool({ tool: name, args, cwd: dataDir, signal });
        try {
          return JSON.parse(result) as T;
        } catch {
          return result as T;
        }
      },
      ask: async <T>(prompt: string, schema: Record<string, unknown>, opts: { tools?: string[]; model?: string } = {}): Promise<T> => {
        const tools = opts.tools ?? allowed;
        const stray = tools.find((t) => !allowed.includes(t));
        if (stray) throw new Error(`${stray} is not in the plugin's tools`);
        return (await this.options.agent.ask({ prompt, schema, tools, cwd: dataDir, signal, ...(opts.model ? { model: opts.model } : {}) })) as T;
      },
      log: (...parts: unknown[]) => log(`plugin ${id}:`, ...parts),
      google: this.google.forPlugin(definition.google ?? [], signal),
    };
  }

  /** Whether the plugin's views may be written to disk (D0076). */
  private keeps(id: string): boolean {
    return this.loaded.get(id)?.definition?.keep !== false;
  }

  private cached(id: string): Cached {
    let c = this.cache.get(id);
    if (!c) {
      c = { view: null, at: null, error: null, failedAt: 0, running: null };
      // The last view from before a restart, so the tab shows something at once; none for one kept in memory only.
      if (this.keeps(id)) {
        try {
          const saved = JSON.parse(readFileSync(join(this.options.dataDir, "plugins", id, "view.json"), "utf8")) as { view?: unknown; at?: unknown };
          const view = cleanView(saved.view);
          if (!("error" in view) && typeof saved.at === "string") {
            c.view = view;
            c.at = saved.at;
          }
        } catch {
          // None kept.
        }
      }
      this.cache.set(id, c);
    }
    return c;
  }

  private answer(c: Cached): PluginViewResponse {
    return { view: c.view, at: c.at, loading: c.running !== null, error: c.error };
  }

  /**
   * GET /api/plugins/:id/view: the last view at once, and a new one worked out in the background when
   * there is none yet, it is older than the plugin's refreshMs, or `fresh` asks; a 'plugin_view'
   * message carries it when it is done. Null for a plugin that is not loaded, on, or has no view.
   */
  view(id: string, fresh = false, now = Date.now()): PluginViewResponse | null {
    const p = this.usable(id);
    if (!p?.definition.view) return null;
    const c = this.cached(id);
    const stale = c.at === null || now - Date.parse(c.at) >= (p.definition.refreshMs ?? DEFAULT_REFRESH_MS);
    const retry = c.error === null || now - c.failedAt >= RETRY_MS;
    if ((fresh || (stale && retry)) && !c.running) c.running = this.refresh(id, p.definition, c);
    return this.answer(c);
  }

  /** Waits for the view being worked out now, if any (tests). */
  async settled(id: string): Promise<void> {
    await this.cache.get(id)?.running;
  }

  private async refresh(id: string, definition: PluginDefinition, c: Cached): Promise<void> {
    // Let the answer that started this go out first, saying it loads.
    await Promise.resolve();
    try {
      const value = await withTimeout(definition.view!(this.context(id, definition, this.stopping.signal)), PLUGIN_TIMEOUT_MS, "the view");
      const view = cleanView(value);
      if ("error" in view) throw new Error(view.error);
      c.view = view;
      c.at = new Date().toISOString();
      c.error = null;
      c.failedAt = 0;
      try {
        const file = join(this.folder(id), "view.json");
        // In memory only (D0076): one from before the plugin said so goes too.
        if (this.keeps(id)) writeFileSync(file, JSON.stringify({ view, at: c.at }));
        else rmSync(file, { force: true });
      } catch {
        // Kept in memory all the same.
      }
    } catch (e) {
      c.error = message(e);
      c.failedAt = Date.now();
      (this.options.log ?? console.error)(`plugin ${id}: view failed: ${c.error}`);
    } finally {
      c.running = null;
      if (this.cache.get(id) === c) this.options.send({ type: "plugin_view", plugin: id, view: this.answer(c) });
    }
  }

  /**
   * POST /api/plugins/:id/search: the plugin's search for `query`. A newer search of the same plugin
   * aborts this one (its signal), which then answers "stopped". Null for a plugin without a search.
   * `submitted`: the person pressed Enter (D0069).
   */
  async search(id: string, query: string, submitted = false): Promise<PluginView | null> {
    const p = this.usable(id);
    if (!p?.definition.search) return null;
    this.searches.get(id)?.abort();
    const controller = new AbortController();
    this.searches.set(id, controller);
    const signal = AbortSignal.any([controller.signal, this.stopping.signal]);
    try {
      const value = await withTimeout(p.definition.search.run(query, this.context(id, p.definition, signal), { submitted }), PLUGIN_TIMEOUT_MS, "the search");
      if (signal.aborted) throw new Error("stopped");
      const view = cleanView(value);
      if ("error" in view) throw new Error(view.error);
      return view;
    } finally {
      if (this.searches.get(id) === controller) this.searches.delete(id);
    }
  }

  /**
   * A row's details (D0062), or null when the plugin is off or has none. Newer ones of the same plugin
   * stop these. Nothing of them is kept, written or logged, the key included.
   */
  async details(id: string, key: string): Promise<PluginDetails | null> {
    const p = this.usable(id);
    if (!p?.definition.details) return null;
    this.opening.get(id)?.abort();
    const controller = new AbortController();
    this.opening.set(id, controller);
    const signal = AbortSignal.any([controller.signal, this.stopping.signal]);
    try {
      const value = await withTimeout(p.definition.details(key, this.context(id, p.definition, signal)), PLUGIN_TIMEOUT_MS, "opening it");
      if (signal.aborted) throw new Error("stopped");
      const details = cleanDetails(value);
      if ("error" in details) throw new Error(details.error);
      return details;
    } finally {
      if (this.opening.get(id) === controller) this.opening.delete(id);
    }
  }

  /**
   * An avatar's picture (D0068), or null when the plugin is off, has no picture() or none for this key.
   * Kept in memory for a while (a search shown again needs them again), never on disk; a failure isn't kept.
   * `signal`: the page no longer wants it (its request was dropped), so one still waiting for a slot leaves.
   */
  async picture(id: string, key: string, signal?: AbortSignal): Promise<Picture | null> {
    const p = this.usable(id);
    if (!p?.definition.picture) return null;
    const name = `${id}\n${key}`;
    const kept = this.pictures.get(name);
    if (kept && Date.now() - kept.at < PICTURE_KEEP_MS) return kept.picture;
    const loading = this.loadingPictures.get(name);
    if (loading) return loading;
    const work = this.loadPicture(id, p.definition, key, signal).then((picture) => {
      this.keepPicture(name, picture);
      return picture;
    });
    this.loadingPictures.set(name, work);
    try {
      return await work;
    } finally {
      this.loadingPictures.delete(name);
    }
  }

  /** Kept newest last, within PICTURES_KEPT and PICTURE_BYTES_KEPT: the oldest go first. */
  private keepPicture(name: string, picture: Picture | null): void {
    this.forgetPicture(name);
    this.pictures.set(name, { at: Date.now(), picture });
    this.pictureBytes += picture?.bytes.byteLength ?? 0;
    while (this.pictures.size > PICTURES_KEPT || this.pictureBytes > PICTURE_BYTES_KEPT) this.forgetPicture(this.pictures.keys().next().value!);
  }

  private forgetPicture(name: string): void {
    const kept = this.pictures.get(name);
    if (!kept) return;
    this.pictureBytes -= kept.picture?.bytes.byteLength ?? 0;
    this.pictures.delete(name);
  }

  /**
   * Waits for one of the plugin's slots: at most PICTURES_AT_ONCE load at once, and at most PICTURES_WAITING
   * wait (more is "busy"). A waiter leaves when its signal ends; a freed slot goes straight to the next one.
   */
  private async takeSlot(id: string, signal: AbortSignal): Promise<() => void> {
    const slots = this.pictureSlots.get(id) ?? { busy: 0, waiting: [] };
    this.pictureSlots.set(id, slots);
    const release = () => {
      const next = slots.waiting.shift();
      if (next) next.go();
      else slots.busy--;
    };
    if (slots.busy < PICTURES_AT_ONCE) {
      slots.busy++;
      return release;
    }
    if (slots.waiting.length >= PICTURES_WAITING) throw new Error("busy: too many pictures are waiting");
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const waiter = {
        go: () => {
          signal.removeEventListener("abort", leave);
          resolve();
        },
      };
      const leave = () => {
        const i = slots.waiting.indexOf(waiter);
        if (i >= 0) slots.waiting.splice(i, 1);
        reject(signal.reason ?? new Error("stopped"));
      };
      signal.addEventListener("abort", leave, { once: true });
      slots.waiting.push(waiter);
    });
    // The slot was handed over as it is: busy counts it still.
    return release;
  }

  private async loadPicture(id: string, definition: PluginDefinition, key: string, dropped?: AbortSignal): Promise<Picture | null> {
    // The time waiting for a slot counts too, and so does the page dropping its request and the runner stopping.
    const signal = AbortSignal.any([AbortSignal.timeout(PICTURE_TIMEOUT_MS), this.stopping.signal, ...(dropped ? [dropped] : [])]);
    const release = await this.takeSlot(id, signal);
    try {
      signal.throwIfAborted();
      const value = await withTimeout(definition.picture!(key, this.context(id, definition, signal)), PICTURE_TIMEOUT_MS, "its picture");
      if (value === null || value === undefined) return null;
      if (!(value instanceof Uint8Array) && !(value instanceof ArrayBuffer)) throw new Error("the plugin's picture() gave back something that is not bytes");
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      if (bytes.byteLength > MAX_PICTURE_BYTES) throw new Error(`the picture is larger than ${MAX_PICTURE_BYTES / 1024} KB`);
      const type = pictureType(bytes);
      if (!type) throw new Error("the picture is not a PNG, JPEG, GIF or WebP");
      return { type, bytes };
    } finally {
      release();
    }
  }

  stop(): void {
    this.stopping.abort();
    this.pictures.clear();
    this.pictureBytes = 0;
  }
}

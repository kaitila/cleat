// The plugin API: what a plugin file (plugins/<id>/plugin.ts) exports. A plugin is a tab in the
// notch's open dock, with an optional hotkey: a view worked out when the tab opens (a calendar's day),
// a search (a CRM's people), or both. It gives back plain data, sections of rows, and the dock draws
// them: no HTML or CSS per plugin. How to write one: docs/plugins.md. Why it is built so: D0057.
import type { PluginAvatar, PluginDetails, PluginEvent, PluginField, PluginIcon, PluginPerson, PluginRow, PluginSection, PluginTimeline, PluginView } from "./shared/protocol";

export type { PluginAvatar, PluginDetails, PluginEvent, PluginField, PluginIcon, PluginPerson, PluginRow, PluginSection, PluginTimeline, PluginView };

/** What the runner hands a plugin's view(), search() and details(). */
export interface PluginContext {
  /** The plugin's id: its folder's name. */
  id: string;
  /** The plugin's own options, from the config file's `plugins.<id>.options` ({} when none). */
  options: Record<string, unknown>;
  /** A folder of the plugin's own, under the runner's data folder, for files it keeps. */
  dataDir: string;
  /** Ends when the person has moved on (a newer search, the runner stopping): pass it to fetch(). */
  signal: AbortSignal;
  /**
   * Calls one MCP tool, such as a claude.ai connector's (`mcp__claude_ai_Google_Calendar__list_events`),
   * with exactly these arguments, and gives back its result: parsed JSON when the result is JSON,
   * else its text. The tool must be in the plugin's `tools`. It runs through Claude Code with the
   * person's login and connectors, and nothing but that one tool can run (D0057). Takes some seconds.
   */
  tool<T = unknown>(name: string, args?: Record<string, unknown>): Promise<T>;
  /**
   * Asks Claude, allowed only the plugin's `tools` (or the ones given), for an answer of the JSON
   * schema's shape. For what a single tool call can't do: several calls, sorting, summing up.
   * Slower than tool(): tens of seconds on a large model.
   */
  ask<T = unknown>(prompt: string, schema: Record<string, unknown>, options?: { tools?: string[]; model?: string }): Promise<T>;
  /** Writes a line to the runner's log, with the plugin's id. */
  log(...parts: unknown[]): void;
}

/**
 * What a plugin's login() is handed: by the runner when the person presses Connect in Settings, whose
 * dialog shows its steps (D0077), or by `cleat plugin login <id>` in a terminal (D0059). It keeps what
 * it gets (a refresh token) in `dataDir`, where view() and search() find it.
 */
export interface PluginLoginContext {
  id: string;
  options: Record<string, unknown>;
  dataDir: string;
  /** Ends when the person cancels the sign-in, or it has waited too long. */
  signal: AbortSignal;
  /** Opens a link in the person's browser (and shows it, for when that can't happen). http and https only. */
  openUrl(url: string): Promise<void>;
  /**
   * Asks the person: in Settings' dialog, or in the terminal. `secret` hides what they type; `choices`
   * makes it a pick of one, answered with its `value` (`initial` then names the one offered). Empty when
   * they give nothing.
   */
  input(question: string, options?: PluginInputOptions): Promise<string>;
  /** A line the person sees: in the dialog, or in the terminal. */
  log(...parts: unknown[]): void;
}

/** How login()'s input() asks. */
export interface PluginInputOptions {
  secret?: boolean;
  initial?: string;
  choices?: PluginChoice[];
}

/** One answer of a choice question. */
export interface PluginChoice {
  value: string;
  label?: string;
}

export interface PluginSearch {
  /** The find field's placeholder. Default: "Search <title>". */
  placeholder?: string;
  /**
   * Search as the person types, a moment after they stop: only for a cheap search (a fetch of an
   * API). Off by default: a search that calls a tool runs when the person presses Enter. A live
   * search runs again on Enter with `submitted` (D0069): the moment for anything slow, such as a tool.
   */
  live?: boolean;
  run(query: string, ctx: PluginContext, how: PluginSearchHow): Promise<PluginView>;
}

/** How a search came about (D0069). */
export interface PluginSearchHow {
  /** The person pressed Enter; false while a live search follows their typing. */
  submitted: boolean;
}

export interface PluginDefinition {
  /** The tab's name. */
  title: string;
  /** The tab's glyph. Default: "list". */
  icon?: PluginIcon;
  /**
   * An Electron accelerator ("CommandOrControl+Alt+C") that opens the dock on this tab, and puts it
   * away when pressed again. The config's `plugins.<id>.hotkey` replaces it (null: none).
   */
  hotkey?: string;
  /** The MCP tools ctx.tool() and ctx.ask() may call, by full name. Nothing else runs for the plugin. */
  tools?: string[];
  /** Whether the plugin is on before the config says either way. Default: true for the person's own, false for the built-in ones. */
  enabled?: boolean;
  /** How long a view is shown before opening the tab works it out again. Default: five minutes. */
  refreshMs?: number;
  /**
   * Whether the runner may keep the last view on disk (view.json), so the tab shows it at once after a
   * restart. Default true. False (D0076): the view is kept in memory only, for one that holds what must
   * not be stored, such as sign-in codes.
   */
  keep?: boolean;
  /** The tab's content when it opens (and while the find field is empty). */
  view?(ctx: PluginContext): Promise<PluginView>;
  search?: PluginSearch;
  /**
   * What a row opens to: `key` is the row's `more` (D0062). Asked for each time a person opens a row,
   * and never kept, so it can hold what shouldn't be stored.
   */
  details?(key: string, ctx: PluginContext): Promise<PluginDetails>;
  /**
   * An avatar's picture (D0068): `key` is its `picture`. Gives back the image's bytes (PNG, JPEG, GIF or
   * WebP, at most 512 KB: a small square, 96 to 160 pixels, looks sharp), or null when there is none.
   * The runner keeps a picture in memory only, for a while, and never writes it to disk.
   */
  picture?(key: string, ctx: PluginContext): Promise<Uint8Array | ArrayBuffer | null>;
  /**
   * A sign-in the plugin needs before it can work, such as an OAuth grant for an API it calls
   * directly: Settings' Connect runs it in the runner (D0077), and `cleat plugin login <id>` in a
   * terminal. Gives back one line saying what it did.
   */
  login?(ctx: PluginLoginContext): Promise<string>;
  /**
   * Whether login() has been done: Settings says Connect before, Reconnect after. Quick and without the
   * network (a file in `dataDir`, say). Left out: Settings can't tell, and says Connect.
   */
  signedIn?(ctx: { id: string; options: Record<string, unknown>; dataDir: string }): boolean;
}

/** Marks a plugin's definition, for the types: `export default definePlugin({ ... })`. */
export function definePlugin(definition: PluginDefinition): PluginDefinition {
  return definition;
}

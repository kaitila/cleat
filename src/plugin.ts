// The plugin API: what a plugin file (plugins/<id>/plugin.ts) exports. A plugin is a tab in the
// notch's open dock, with an optional hotkey: a view worked out when the tab opens (a calendar's day),
// a search (a CRM's people), or both. It gives back plain data, sections of rows, and the dock draws
// them: no HTML or CSS per plugin. How to write one: docs/plugins.md. Why it is built so: D0057.
import type { GoogleAccount, PluginAvatar, PluginDetails, PluginEvent, PluginField, PluginIcon, PluginPerson, PluginRow, PluginSection, PluginTimeline, PluginView } from "./shared/protocol";

export type { GoogleAccount, PluginAvatar, PluginDetails, PluginEvent, PluginField, PluginIcon, PluginPerson, PluginRow, PluginSection, PluginTimeline, PluginView };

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
  /** The Google accounts linked in Settings → Accounts (D0081), for a plugin that declares `google` scopes. */
  google: PluginGoogle;
}

/**
 * The Google accounts the runner keeps (D0081): one sign-in per account, linked once in Settings →
 * Accounts and shared by every plugin. A plugin never sees a refresh token or a client secret: it asks
 * for a short-lived access token for an account the person picked, for one of the scopes it declared.
 */
export interface PluginGoogle {
  /** The linked accounts, each with the scopes it has given Cleat. */
  accounts(): Promise<GoogleAccount[]>;
  /**
   * An access token (good for some minutes) for `email` and `scope`, one of the plugin's `google` scopes.
   * Throws, saying what to do, when the account isn't linked, hasn't given that scope, or its sign-in
   * was revoked.
   */
  token(email: string, scope: string): Promise<string>;
}

/** What login() gets besides: linking an account, or adding a scope to one (incremental consent). */
export interface PluginLoginGoogle extends PluginGoogle {
  /**
   * Links a Google account in this sign-in (its page, its questions): Google's consent page asks for
   * `scopes` (each one of the plugin's `google` scopes) together with what the plugins that are on use,
   * and keeps what was given before. `email` names the account to add the scopes to (Google preselects
   * it). Gives back the account as it is now. Only on the person's say: ask before calling it.
   */
  link(options?: { scopes?: string[]; email?: string }): Promise<GoogleAccount>;
}

/**
 * What a plugin's login() is handed: by the runner when the person presses Connect in Settings, whose
 * dialog shows its steps (D0077), or by `cleat plugin login <id>` in a terminal (D0059). It keeps what
 * it gets in `dataDir`, where view() and search() find it. A Google sign-in is the runner's, not the
 * plugin's (D0081): the plugin keeps which linked accounts the person picked, never their tokens.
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
  /** The linked Google accounts, and linking one (D0081). */
  google: PluginLoginGoogle;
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
  /**
   * One line saying what the plugin gives, at most 80 characters ("Today's meetings, from your Google
   * Calendar"): the first run offers it with this line (D0091), and Settings → Plugins shows it.
   */
  about?: string;
  /** The tab's glyph. Default: "list". */
  icon?: PluginIcon;
  /**
   * An Electron accelerator ("CommandOrControl+Alt+C") that opens the dock on this tab, and puts it
   * away when pressed again. The config's `plugins.<id>.hotkey` replaces it (null: none).
   */
  hotkey?: string;
  /** The MCP tools ctx.tool() and ctx.ask() may call, by full name. Nothing else runs for the plugin. */
  tools?: string[];
  /**
   * The Google scopes the plugin uses through ctx.google (D0081), as full URLs
   * ("https://www.googleapis.com/auth/calendar.readonly"). ctx.google.token() gives tokens for these
   * only, and linking an account asks for them while the plugin is on.
   */
  google?: string[];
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
  signedIn?(ctx: PluginSignedInContext): boolean;
}

/** What signedIn() is handed: no network, so the linked Google accounts come as a list (D0081). */
export interface PluginSignedInContext {
  id: string;
  options: Record<string, unknown>;
  dataDir: string;
  googleAccounts: GoogleAccount[];
}

/** Marks a plugin's definition, for the types: `export default definePlugin({ ... })`. */
export function definePlugin(definition: PluginDefinition): PluginDefinition {
  return definition;
}

// `cleat setup`'s Plugins step (D0091): the built-in plugins offered as a multiselect (none ships now, D0114: the step is left out),
// each with its one line (`about`), off unless the config already turns it on. Only the switches are set
// here: a plugin's account is linked in the app (Settings → Accounts, one Google consent for every plugin
// that is on), or with `cleat plugin login <id>`, and the outro says so. Under --yes nothing is asked and
// nothing changes: the first run in the island offers the same switches. --plugins answers it for scripts.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PLUGIN_ID } from "../runner/config";
import { BUILT_IN_DIR, definitionOf, PLUGIN_FILE } from "../runner/plugins";
import { writePluginSetting } from "../runner/settings";

/** A built-in plugin as setup offers it. `on`: what the config (or the plugin's own default) says now. */
export interface PluginOffer {
  id: string;
  title: string;
  about: string;
  /** It reads the linked Google accounts (declares Google scopes). */
  google: boolean;
  /** It has a sign-in of its own. */
  login: boolean;
  on: boolean;
}

/** The built-in plugins, by folder name, each that loads. `settings`: the config's `plugins`. */
export async function pluginOffers(settings: Record<string, { enabled?: boolean } | undefined>, dir = BUILT_IN_DIR): Promise<PluginOffer[]> {
  let ids: string[];
  try {
    ids = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && PLUGIN_ID.test(d.name) && existsSync(join(dir, d.name, PLUGIN_FILE)))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
  const offers: PluginOffer[] = [];
  for (const id of ids) {
    try {
      const d = definitionOf(await import(join(dir, id, PLUGIN_FILE)));
      if ("error" in d) continue;
      offers.push({ id, title: d.title, about: d.about ?? "", google: (d.google ?? []).length > 0, login: Boolean(d.login), on: settings[id]?.enabled ?? d.enabled ?? false });
    } catch {
      // One that can't be loaded isn't offered: Settings → Plugins says why.
    }
  }
  return offers;
}

/** --plugins: a comma-separated list of ids ("" for none). An error names the word that isn't an id. */
export function parsePluginsFlag(value: string): { ok: true; ids: string[] } | { ok: false; error: string } {
  const ids = value
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean);
  const bad = ids.find((id) => !PLUGIN_ID.test(id));
  return bad ? { ok: false, error: `--plugins ${value}: "${bad}" is not a plugin's name (lowercase letters, digits and dashes)` } : { ok: true, ids: [...new Set(ids)] };
}

/** The ids given that aren't offered: said, and left alone. */
export function unknownPlugins(offers: PluginOffer[], ids: string[]): string[] {
  return ids.filter((id) => !offers.some((o) => o.id === id));
}

/** The choices of the multiselect: each plugin with its line. */
export function pluginChoices(offers: PluginOffer[]): { value: string; label: string; hint?: string }[] {
  return offers.map((o) => ({ value: o.id, label: o.title, ...(o.about ? { hint: o.about } : {}) }));
}

/** Writes each plugin whose switch changed to the config file's `plugins`. Gives back the ones written. */
export function writePlugins(path: string, offers: PluginOffer[], on: string[]): string[] {
  const changed = offers.filter((o) => o.on !== on.includes(o.id));
  for (const o of changed) writePluginSetting(path, o.id, { enabled: on.includes(o.id) });
  return changed.map((o) => o.id);
}

/**
 * The outro's line for the plugins turned on that need an account: where to link it. `app`: whether the
 * app's window is on this machine (else the runner's /settings page, `url`).
 */
export function accountsLine(offers: PluginOffer[], on: string[], app: boolean, url: string | null): string | null {
  const need = offers.filter((o) => on.includes(o.id) && (o.google || o.login));
  if (!need.length) return null;
  const names = need.map((o) => o.title).join(" and ");
  const where = app ? "Settings → Accounts (the tray menu's Settings…)" : `${url ? `${url}/settings` : "the runner's /settings page"}, under Accounts`;
  return `${names} ${need.length > 1 ? "need" : "needs"} an account: link it in ${where}, or run cleat plugin login ${need[0]!.id}`;
}

// A plugin's avatar (D0068): initials in a round or square shape, and over them the plugin's picture
// once it has loaded. The picture comes from the runner (GET /api/plugins/:id/picture), never from a
// link the plugin gave. Everything a plugin gives is set as text.

/** The first letters of a name's first and last words: "Ada Lovelace" → "AL", "acme" → "A". */
export function initialsOf(name) {
  const words = String(name ?? "")
    .replace(/\(.*?\)/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
  if (!words.length) return "";
  const first = [...words[0]][0];
  const last = words.length > 1 ? [...words[words.length - 1]][0] : "";
  return (first + last).toUpperCase();
}

/** Where a plugin's picture is served, or null when the plugin gives none. */
export function pictureUrl(plugin, key) {
  if (!plugin?.pictures || typeof key !== "string" || !key) return null;
  return `/api/plugins/${encodeURIComponent(plugin.id)}/picture?key=${encodeURIComponent(key)}`;
}

/**
 * The avatar as an element: `name` gives the initials when the plugin gave none, `src` the picture's
 * address (null: initials only), `tone` a small dot on its corner.
 */
export function avatarEl(doc, avatar, { name, src = null, tone } = {}) {
  const el = doc.createElement("span");
  el.className = "avatar";
  el.dataset.shape = avatar?.shape === "square" ? "square" : "round";
  el.setAttribute("aria-hidden", "true");
  if (tone) el.dataset.tone = tone;
  const letters = doc.createElement("span");
  letters.className = "avatar-initials";
  letters.textContent = avatar?.initials || initialsOf(name);
  el.append(letters);
  if (src) {
    const img = doc.createElement("img");
    img.className = "avatar-picture";
    img.alt = "";
    img.decoding = "async";
    img.loading = "lazy";
    img.draggable = false;
    img.addEventListener("load", () => (el.dataset.loaded = ""), { once: true });
    // None, or it failed: the initials stay.
    img.addEventListener("error", () => img.remove(), { once: true });
    img.src = src;
    el.append(img);
  }
  return el;
}

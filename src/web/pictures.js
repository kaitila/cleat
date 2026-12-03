// The pictures sent with a person's message, as thumbnails under its text: the chat view's and the
// dock's (D0056, D0067). A picture the runner keeps (a uuid .png in its images folder) is served by
// GET /api/images/<name>; any other path, or one gone from the runner, is shown as quiet text.

const SERVED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/;

/** The name GET /api/images/ serves a path by, or null when the runner does not keep it. */
export function servedName(path) {
  const name = String(path).split(/[\\/]/).at(-1) ?? "";
  return SERVED.test(name) ? name : null;
}

/** One quiet line of text, set as textContent. */
function note(text) {
  const el = document.createElement("span");
  el.className = "attachment mono muted";
  el.textContent = text;
  return el;
}

/**
 * A user event's pictures as a row of thumbnails, or null without any: its `imagePath` (a snip sent
 * from the pop-up) first, then its `images`, each titled by the "[Image #n]" its text names it with.
 */
export function messagePictures(event) {
  const list = [];
  if (typeof event.imagePath === "string" && event.imagePath) list.push({ path: event.imagePath, label: "Picture" });
  if (Array.isArray(event.images)) event.images.forEach((path, i) => list.push({ path: String(path), label: `[Image #${i + 1}]` }));
  if (list.length === 0) return null;
  const row = document.createElement("div");
  row.className = "msg-images";
  for (const { path, label } of list) {
    const name = servedName(path);
    if (!name) {
      row.append(note(`${label} ${path}`));
      continue;
    }
    const img = document.createElement("img");
    img.className = "msg-image";
    img.alt = label;
    img.title = label;
    img.loading = "lazy";
    img.src = `/api/images/${name}`;
    img.addEventListener("error", () => img.replaceWith(note(`${label} ${path}`)), { once: true });
    row.append(img);
  }
  return row;
}

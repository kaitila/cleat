// The dock's "+" (D0136): the menu's items, and adding a folder through PUT /api/settings.
import { describe, expect, test } from "bun:test";
import { addFolder, addItems, MAX_SHOWN } from "../../src/web/dock-add.js";

describe("addItems", () => {
  test("the suggested folders with ~, then the dialog", () => {
    expect(addItems(["/home/me/web", "/srv/x"], "/home/me", { pick: true })).toEqual([
      { action: "folder:/home/me/web", label: "~/web" },
      { action: "folder:/srv/x", label: "/srv/x" },
      { action: "pick", label: "Choose another folder…" },
    ]);
  });

  test("no suggestions: the dialog alone; no dialog: Settings", () => {
    expect(addItems(null, "/h", { pick: true })).toEqual([{ action: "pick", label: "Choose folder…" }]);
    expect(addItems([], "/h")).toEqual([{ action: "settings", label: "Type a path…" }]);
  });

  test("at most MAX_SHOWN folders", () => {
    const many = Array.from({ length: 12 }, (_, i) => `/p/${i}`);
    expect(addItems(many, "/h", { pick: true }).length).toBe(MAX_SHOWN + 1);
  });
});

/** A fake runner: GET answers `now`, PUT answers `put` and is recorded. */
function runner(now: unknown, put: Response | null = null) {
  const puts: { workspaces: { name: string; path: string }[] }[] = [];
  const get = (async (_url: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      puts.push(JSON.parse(String(init.body)));
      return put ?? Response.json({});
    }
    return Response.json(now);
  }) as unknown as typeof fetch;
  return { get, puts };
}

describe("addFolder", () => {
  test("adds it at the end, named after itself, keeping the rest of the settings", async () => {
    const r = runner({ theme: "dark", workspaces: [{ name: "web", path: "/a/web" }] });
    expect(await addFolder("/b/web", r.get)).toEqual({ added: "web-2" });
    expect(r.puts[0]).toEqual({ theme: "dark", workspaces: [{ name: "web", path: "/a/web" }, { name: "web-2", path: "/b/web" }] } as never);
  });

  test("a folder that is one already is not sent", async () => {
    const r = runner({ workspaces: [{ name: "web", path: "/a/web" }] });
    expect(await addFolder("/a/web", r.get)).toEqual({ already: "web" });
    expect(r.puts).toEqual([]);
  });

  test("the runner's refusal, in its words", async () => {
    const r = runner({ workspaces: [] }, Response.json({ field: "workspaces.0.path", error: "no folder at /x" }, { status: 400 }));
    expect(await addFolder("/x", r.get)).toEqual({ error: "no folder at /x" });
  });
});

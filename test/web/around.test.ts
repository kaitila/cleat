// What is around a task besides its words (D0131): the windows on screen and what a picture shows.
import { describe, expect, test } from "bun:test";
import { bareTitle, frontWorkspace, NOTHING_SEEN, seenOf, showsFolder, WINDOWS_MAX } from "../../src/web/around.js";

describe("bareTitle", () => {
  test("drops the app's name at the end of a title", () => {
    expect(bareTitle("continue.js — cleat — Visual Studio Code")).toBe("continue.js — cleat");
    expect(bareTitle("Pull requests · kaitila/cleat - Google Chrome")).toBe("Pull requests · kaitila/cleat");
    expect(bareTitle("~/projects/cleat")).toBe("~/projects/cleat");
    expect(bareTitle(undefined)).toBe("");
  });
});

describe("seenOf", () => {
  test("the first window is the front one; the pictures' words are their own", () => {
    const seen = seenOf(["installer.ts — cleat — Cursor", "Inbox - Gmail"], ["Calendar week view", "Monday"]);
    expect([...seen.front]).toEqual(["installer", "cleat"]);
    expect(seen.frontText).toBe("installer.ts — cleat");
    expect(seen.aroundText).toBe("Inbox - Gmail");
    expect([...seen.picture]).toEqual(["calendar", "week", "view", "monday"]);
  });
  test("anything else is nothing seen", () => {
    expect(seenOf(null).front.size).toBe(0);
    expect(seenOf([3, "", "  "]).frontText).toBe("");
    expect(NOTHING_SEEN.picture.size).toBe(0);
    expect(seenOf(Array.from({ length: 40 }, (_, i) => `w${i}`)).aroundText.split("\n")).toHaveLength(WINDOWS_MAX - 1);
  });
});

describe("showsFolder and frontWorkspace", () => {
  const cleat = { name: "cleat", path: "/Users/me/projects/cleat" };
  const web = { name: "web", path: "/Users/me/projects/web" };
  const gamma = { name: "gamma", path: "/home/me/code/gamma-app/" };
  test("by its path, its path from home, or a name long enough not to be an everyday word", () => {
    expect(showsFolder("me@mac: /Users/me/projects/cleat", cleat)).toBe(true);
    expect(showsFolder("~/projects/cleat — zsh", cleat)).toBe(true);
    expect(showsFolder("prompt.js — cleat", cleat)).toBe(true);
    expect(showsFolder("~/code/gamma-app/src", gamma)).toBe(true);
    expect(showsFolder("gamma-app [WSL: Ubuntu]", gamma)).toBe(true);
    expect(showsFolder("~/projects/web", web)).toBe(true);
    expect(showsFolder("The web we lost", web)).toBe(false);
    expect(showsFolder("~/projects/cleat-context — zsh", cleat)).toBe(false);
    expect(showsFolder("cleats for the boat", cleat)).toBe(false);
    expect(showsFolder("", cleat)).toBe(false);
  });
  test("only one workspace in the front window counts", () => {
    expect(frontWorkspace(seenOf(["~/projects/web"]), [cleat, web])).toBe("web");
    expect(frontWorkspace(seenOf(["diff cleat ~/projects/web"]), [cleat, web])).toBe("web");
    expect(frontWorkspace(seenOf(["cleat and gamma-app"]), [cleat, web, gamma])).toBeNull();
    expect(frontWorkspace(seenOf(["Inbox", "~/projects/web"]), [cleat, web])).toBeNull();
  });
});

test("frontWorkspace: a path decides over a name, and the deepest folder over the one holding it", () => {
  const projects = { name: "projects", path: "/Users/me/projects" };
  const cleat = { name: "cleat", path: "/Users/me/projects/cleat" };
  expect(frontWorkspace(seenOf(["~/projects/cleat/src — zsh"]), [projects, cleat])).toBe("cleat");
  expect(frontWorkspace(seenOf(["~/projects — zsh"]), [projects, cleat])).toBe("projects");
  // A folder that holds another is never told by its name: "projects" is in many titles.
  expect(frontWorkspace(seenOf(["Side projects I like"]), [projects, cleat])).toBeNull();
});

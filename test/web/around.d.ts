// Types for src/web/around.js, which has none of its own.
declare module "*/web/around.js" {
  export interface Seen {
    front: Set<string>;
    frontText: string;
    aroundText: string;
    picture: Set<string>;
    pictureText: string;
  }
  export const WINDOWS_MAX: number;
  export const NOTHING_SEEN: Seen;
  export function bareTitle(title: unknown): string;
  export function seenOf(windows: unknown, pictures?: unknown[]): Seen;
  export function showsFolder(title: string, workspace: { name: string; path?: string }): boolean;
  export function frontWorkspace(seen: Seen, workspaces: { name: string; path?: string }[]): string | null;
}

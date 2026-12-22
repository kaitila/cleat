// Types for src/web/whereabouts.js, which has none of its own.
declare module "*/web/whereabouts.js" {
  export function naming(text: string, name: string): "told" | "named" | null;
  export function workspaceFor(
    text: string,
    sessions: { workspace: string; title: string; updatedAt: string }[],
    options: { workspaces: string[]; workspace: string | null; shown?: string | null; front?: string | null; picture?: Set<string>; pictureText?: string },
  ): { name: string; told: boolean } | null;
}

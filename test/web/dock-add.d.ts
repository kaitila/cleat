// Types for src/web/dock-add.js, so the tests typecheck (see chat-format.d.ts for why they live here).
declare module "*/web/dock-add.js" {
  export const MAX_SHOWN: number;
  export function addItems(suggestions: string[] | null | undefined, home: string | undefined, options?: { pick?: boolean }): { action: string; label: string }[];
  export function addFolder(path: string, get?: typeof fetch): Promise<{ added: string } | { already: string } | { error: string }>;
}

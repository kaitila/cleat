// Types for src/web/ink.js, a plain JavaScript module, as the tests use it.
declare module "*/web/ink.js" {
  export const INK_LEVELS: number;
  export function revealCut(text: string, at: number, streaming: boolean): number;
}

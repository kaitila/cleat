// Types for src/web/kept-replies.js, so the tests typecheck (see chat-format.d.ts).
declare module "*/web/kept-replies.js" {
  interface Queue { paused: string; items: { prompt: string; images: string[] }[] }
  export const AWAY_MS: number;
  export function packReplies(state: { texts: [string, string][]; box: { pictures: Record<string, (string | null)[]>; queues: Record<string, Queue> }; selected?: string | null; now?: number }): string | null;
  export function unpackReplies(json: string | null, now?: number): { selected: string | null; typed: [string, string][]; pictures: Record<string, string[]>; queues: Record<string, Queue> };
}

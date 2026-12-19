// Types for src/web/turn-sheet.js and src/web/ask-place.js, so the tests typecheck (see chat-format.d.ts).
declare module "*/web/turn-sheet.js" {
  interface TurnLike { state: string; error: string; outcome: { text: string; seq?: number } | null; count: number; steps: { kind: string }[]; events: { kind: string; durationMs?: number; costUsd?: number; isError?: boolean }[] }
  export const ASKED_MAX: number;
  export const NO_WORDS: string;
  export function askedIsLong(text: unknown): boolean;
  export function askedRest(text: unknown, title: unknown): string;
  export function cameOf(turn: TurnLike): string;
  export function tookText(turn: TurnLike): string;
  export function failedText(turn: TurnLike): string;
  export function foldText(turn: TurnLike): string;
  export function restOf(input: unknown, drawn: string[]): Record<string, unknown> | undefined;
}
declare module "*/web/ask-place.js" {
  export const ARM_MS: number;
  export const OVER_TEXT: Record<"answered" | "stopped" | "over", string>;
  export function fromText(title: unknown): string;
  export function nextAsk(state: { current: string | null; wanted: string | null; stillOpen: boolean | null; pointed: boolean; busy: boolean; answered: boolean }): { hold: true; over: boolean } | { hold?: undefined; show: string | null };
}

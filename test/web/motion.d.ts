// Types for src/web/motion.js, a plain JavaScript module, as the tests use it.
declare module "*/web/motion.js" {
  export interface Spring { stiffness: number; damping: number }
  export const REST: number;
  export const SAMPLES: number;
  export const SPRINGS: Record<"gentle" | "snappy" | "bouncy" | "soft" | "drop", Spring>;
  export function position(spring: Spring, t: number, v0?: number): number;
  export function settleTime(spring: Spring, rest?: number, v0?: number): number;
  export function springCurve(spring: Spring, samples?: number, v0?: number): { points: number[]; ms: number; css: string };
  export function setOff(name: string, v0: number): { easing: string; duration: number } | null;
  export function linearStops(easing: string): [number, number][] | null;
  export function easeAt(easing: string, p: number): { value: number; slope: number } | null;
  export function springOf(easing: string): string | null;
  export function springTokens(springs?: Record<string, Spring>): string[];
}

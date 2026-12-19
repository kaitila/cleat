// Types for src/web/update.js, so the tests typecheck (see chat-format.d.ts for why they live here).
declare module "*/web/update.js" {
  type Info = import("../../src/shared/protocol").UpdateInfo;
  export const LATER: string;
  export function updateView(info: Info | null): { line: string; tone: "quiet" | "new" | "bad"; action: "check" | "install" | null; label: string; notes: string | null };
  export function updatePrompt(info: Info | null, later: string | null): { text: string; ask: boolean } | null;
}

// Types for site/error/codes.js, the error page's catalogue, so the tests typecheck (see test/web/chat-format.d.ts).
declare module "*/site/error/codes.js" {
  export const CODES: Record<string, { title: string; what: string; fixes: string[] }>;
}

declare module "*/pictures.js" {
  export function servedName(path: string): string | null;
  export function messagePictures(event: unknown): unknown;
  export function linkLabel(url: string): string | null;
  export function setSaid(el: unknown, text: string): void;
}

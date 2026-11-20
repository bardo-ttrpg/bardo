/** Length of `text` in UTF-8 bytes, without TextEncoder (core has no DOM or Node types). */
export function utf8Length(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

export const LINE_CONTROL = /[\p{Cc}\u2028\u2029]/u;
export const COMMENT_MARK = /<!--|-->/;
export const PROSE_CONTROL = /(?![\t\n])\p{Cc}/u;
export const C0_OR_DEL = /(?![\u0080-\u009f])\p{Cc}/u;
export const C0_OR_DEL_ALL = /(?![\u0080-\u009f])\p{Cc}/gu;
export const PATH_FORBIDDEN = /[/\\:*?"<>|]/u;
export const PATH_FORBIDDEN_ALL = /[/\\:*?"<>|]/gu;
const CONTROL = /(?![\t\n])[\p{Cc}\p{Cf}\u2028\u2029]/gu;
const HAS_CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
/** `s` as a regular-expression source that matches exactly that text. */
export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const stripControl = (text: string) => text.replace(CONTROL, "");
/** Whether a protected value holds a control or invisible character (tab and newline too). */
export const hasControl = (text: string) => HAS_CONTROL.test(text);

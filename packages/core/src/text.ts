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

/**
 * Characters output never carries: C0 controls but tab and newline, DEL, C1 controls, line and
 * paragraph separators and invisible format characters (zero-width spaces and joiners, bidi
 * controls, soft hyphens). The output boundary strips them before it redacts (review m2 r3 F3),
 * so a name split by one cannot join up again after hiding. Protected metadata (a name, a
 * shown_as, a secret: value) may not hold them at all, and every protection is normalized with
 * the same class (review m2 r4 F2).
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the point
const HAS_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/u;
export const stripControl = (text: string) => text.replace(CONTROL, "");
/** Whether a protected value holds a control or invisible character (tab and newline too). */
export const hasControl = (text: string) => HAS_CONTROL.test(text);

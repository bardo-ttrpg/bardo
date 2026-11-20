import { stripControl } from "./text.ts";

/**
 * What a reader may take a character of "gm only" for: the plain letter, then the characters that
 * look like it (code points, because the letters are invisible to review). A small table for the
 * letters of one marker, not the Unicode confusables list: a lookalike outside it is a residual
 * (review m5-sec P2-1).
 */
const LOOKALIKES: Readonly<Record<string, readonly number[]>> = {
  g: [0x261, 0x50d],
  m: [0x39c, 0x41c, 0x43c],
  o: [0x39f, 0x3bf, 0x41e, 0x43e, 0x585, 0x1d0f, 0x2c9e, 0x2c9f],
  n: [0x274, 0x578],
  l: [0x49, 0x196, 0x1c0, 0x4c0, 0x4cf],
  y: [0x28f, 0x3a5, 0x3b3, 0x443, 0x4ae, 0x4af],
};

const FOLD = new Map<string, string>(
  Object.entries(LOOKALIKES).flatMap(([letter, codes]) =>
    codes.map((code) => [String.fromCharCode(code), letter] as const),
  ),
);

/** Characters a renderer draws as nothing, or draws on the letter before them. */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{M}]/gu;

/** `text` with each lookalike of a letter of "gm only" read as that letter. */
export const foldLookalikes = (text: string): string => {
  let out = "";
  for (const ch of text) out += FOLD.get(ch) ?? ch;
  return out;
};

/**
 * `text` as a viewer who cannot tell the unseen from the absent reads it: compatibility forms
 * folded, control, format, default-ignorable and combining characters dropped, lookalikes of the
 * letters of "gm only" read as those letters. Only ever used to widen what is hidden.
 */
export const skeleton = (text: string): string =>
  foldLookalikes(stripControl(text.normalize("NFKD")).replace(UNSEEN, ""));
